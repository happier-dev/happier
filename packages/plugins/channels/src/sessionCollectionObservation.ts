import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { CHANNEL_DELIVERIES_COLLECTION, CHANNEL_DELIVERIES_INDEX_ID, CHANNEL_STATE_COLLECTION, CHANNEL_STATE_INDEX_ID, CHANNEL_STATE_RECORD_KIND } from './collections.js';
import {
  conversationSessionBindingSelection,
  readConversationBindingManagementRows,
  readConversationSessionBindingDeliveryTargets,
  type ConversationBindingManagementRow,
} from './accountLocalBindingPolicy.js';
import { readSessionPullRequestBindingRows, sessionPullRequestBindingSelection } from './sessionPullRequestBindings.js';
import { createChannelsCollectionAccess } from './collectionUpdateRequired.js';

/** Content-free watches follow the selected Session's currently admitted membership. */
export async function observeConversationSessionCollections(invalidate: () => void, input: Readonly<{
  accountStorage: PluginAccountStorageScope;
  sessionId: string;
  signal: AbortSignal;
  scope: 'outward' | 'conversations' | 'pullRequestWatch';
  onBindingsObserved?: (bindings: readonly ConversationBindingManagementRow[]) => void;
  watchPullRequestSettings?: () => { dispose(): void };
}>) {
  const access = createChannelsCollectionAccess(input.accountStorage);
  const state = access.storage.collection(CHANNEL_STATE_COLLECTION);
  const deliveries = input.scope === 'pullRequestWatch' ? undefined : access.storage.collection(CHANNEL_DELIVERIES_COLLECTION);
  const dependencies = new Map<string, { dispose(): void }>();
  let disposed = input.signal.aborted;
  let pending = false;
  let reading = false;
  const notify = () => { if (!disposed && !input.signal.aborted) invalidate(); };
  async function refresh(notifyAfterRefresh = false) {
    pending = true;
    if (reading || disposed) return;
    reading = true;
    try {
      while (pending && !disposed && !input.signal.aborted) {
        pending = false;
        const selection = { collection: state, sessionId: input.sessionId, signal: input.signal };
        let observedBindings: readonly ConversationBindingManagementRow[] | undefined;
        let targets: readonly Readonly<{ bindingId: string; connectionId: string }>[];
        if (input.scope === 'pullRequestWatch') {
          targets = (await readSessionPullRequestBindingRows(selection))
            .map(({ binding }) => ({ bindingId: binding.id, connectionId: binding.connectionId }));
        } else if (input.scope === 'conversations' && input.onBindingsObserved !== undefined) {
          observedBindings = (await readConversationBindingManagementRows(selection)).bindings;
          targets = observedBindings.map(({ bindingId, connectionId }) => ({ bindingId, connectionId }));
        } else {
          targets = await readConversationSessionBindingDeliveryTargets(selection);
        }
        if (disposed || input.signal.aborted) break;
        const wanted = new Map<string, () => { dispose(): void }>();
        if (input.watchPullRequestSettings && targets.length > 0) {
          wanted.set('pull-request-settings', input.watchPullRequestSettings);
        }
        const deliveryPrefixes = new Map<string, readonly [string, string]>();
        const statePrefixes = new Map<string, readonly [string | null, string | null, string]>();
        for (const target of targets) {
          if (deliveries) {
            deliveryPrefixes.set(target.bindingId, [target.connectionId, target.bindingId]);
          }
          if (input.scope === 'outward') continue;
          statePrefixes.set(`connection:${target.connectionId}`, [
            target.connectionId,
            null,
            CHANNEL_STATE_RECORD_KIND.connection,
          ]);
          if (input.scope === 'pullRequestWatch') continue;
          statePrefixes.set(`frontier:${target.bindingId}`, [
            null,
            target.bindingId,
            CHANNEL_STATE_RECORD_KIND.projectionFrontier,
          ]);
        }
        if (deliveries && deliveryPrefixes.size > 0) {
          const orderedDeliveryKeys = [...deliveryPrefixes.keys()].sort();
          const orderedDeliveryPrefixes = orderedDeliveryKeys.map((key) => deliveryPrefixes.get(key)!);
          const deliveryWatchKey = `deliveries:${orderedDeliveryKeys.join('\n')}`;
          wanted.set(deliveryWatchKey, () => deliveries.watch(
            orderedDeliveryPrefixes.length === 1
              ? {
                index: CHANNEL_DELIVERIES_INDEX_ID.byOwnerAttention,
                prefix: orderedDeliveryPrefixes[0]!,
                order: 'asc',
              }
              : {
                index: CHANNEL_DELIVERIES_INDEX_ID.byOwnerAttention,
                prefixes: orderedDeliveryPrefixes,
                order: 'asc',
              },
            notify,
          ));
        }
        if (statePrefixes.size > 0) {
          const orderedStateKeys = [...statePrefixes.keys()].sort();
          const orderedStatePrefixes = orderedStateKeys.map((key) => statePrefixes.get(key)!);
          const stateWatchKey = `state:${orderedStateKeys.join('\n')}`;
          wanted.set(stateWatchKey, () => state.watch(
            orderedStatePrefixes.length === 1
              ? {
                index: CHANNEL_STATE_INDEX_ID.byConnectionBindingV2,
                prefix: orderedStatePrefixes[0]!,
                order: 'asc',
              }
              : {
                index: CHANNEL_STATE_INDEX_ID.byConnectionBindingV2,
                prefixes: orderedStatePrefixes,
                order: 'asc',
              },
            notify,
          ));
        }
        for (const [key, observation] of dependencies) {
          if (wanted.has(key)) continue;
          observation.dispose();
          dependencies.delete(key);
        }
        for (const [key, observe] of wanted) {
          if (dependencies.has(key)) continue;
          dependencies.set(key, observe());
        }
        if (observedBindings !== undefined && !pending && !disposed && !input.signal.aborted) {
          input.onBindingsObserved?.(observedBindings);
        }
      }
      if (notifyAfterRefresh) notify();
    } catch {
      if (access.updateRequired !== undefined) {
        // Publish the settled refusal once, then retire this observer. Row and
        // reset hints cannot update its compiled Collection contract; a new
        // Resource activation owns the next admitted membership read.
        notify();
        dispose();
        return;
      }
      // The subsequent Resource read owns the typed migration/storage failure.
      // Retire dependencies rather than continuing with an unverified membership.
      for (const observation of dependencies.values()) observation.dispose();
      dependencies.clear();
      notify();
    } finally {
      reading = false;
    }
  }
  const membership = state.watch(input.scope === 'pullRequestWatch'
    ? sessionPullRequestBindingSelection({ sessionId: input.sessionId, includeAccountRelations: true })
    : conversationSessionBindingSelection(input.sessionId), () => {
    if (input.watchPullRequestSettings) {
      // Attach Settings before invalidating the first read that can consume them.
      void refresh(true);
      return;
    }
    notify();
    void refresh();
  });
  function dispose() {
    if (disposed) return;
    disposed = true;
    membership.dispose();
    for (const observation of dependencies.values()) observation.dispose();
    dependencies.clear();
    input.signal.removeEventListener('abort', dispose);
  }
  if (disposed) membership.dispose();
  else {
    input.signal.addEventListener('abort', dispose, { once: true });
    // An observer is acquired only after its initial dependencies are attached.
    // The caller's first read then covers the acquisition gap without a fake change.
    await refresh();
  }
  return { dispose };
}
