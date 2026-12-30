import {
  findCommunityIndexRegistrySourceV1,
  REGISTRY_ACTION_OUTPUT_SCHEMAS_V1,
  type RegistryItemSummaryV1,
} from '@happier-dev/protocol/registries';

import {
  readFollowedCommunityListings,
  readStorePublishDestinationIndexUrl,
  type StorePublishDestination,
} from '@/sync/api/communityIndex/apiCommunityIndexPublisher';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';

export type CommunityIndexFollowingResult =
  | Readonly<{ ok: true; listings: readonly RegistryItemSummaryV1[]; incomplete?: true }>
  | Readonly<{ ok: false; code: 'failed' | 'sign_in_required' }>;

const membershipListeners = new Set<(scope: ServerAccountScope) => void>();

export function subscribeCommunityFollowingChanges(scope: ServerAccountScope, onChange: () => void): () => void {
  const listener = (changed: ServerAccountScope) => {
    if (areServerAccountScopesEqual(scope, changed)) onChange();
  };
  membershipListeners.add(listener);
  return () => { membershipListeners.delete(listener); };
}

export function notifyCommunityFollowingChanged(scope: ServerAccountScope): void {
  for (const listener of membershipListeners) listener(scope);
}

export async function readCommunityFollowingListings(
  destinations: readonly StorePublishDestination[],
  signal?: AbortSignal,
): Promise<CommunityIndexFollowingResult> {
  const scope = destinations[0]?.scope;
  if (!scope) return { ok: false, code: 'sign_in_required' };

  const reads = await Promise.all(destinations.map(async destination => ({
    destination, result: await readFollowedCommunityListings(destination, signal),
  })));
  const available = [];
  let incomplete = false;
  for (const { destination, result } of reads) {
    if (result.ok) {
      available.push({ destination, listings: result.value.listings });
    } else if (result.code !== 'action' ||
      (result.failure.errorCode !== 'account_service_sign_in_required' && result.failure.errorCode !== 'directory_identity_not_linked')) {
      incomplete = true;
    }
  }
  if (!available.length) return { ok: false, code: incomplete ? 'failed' : 'sign_in_required' };
  if (available.every(({ listings }) => !listings.length)) return { ok: true, listings: [], ...(incomplete ? { incomplete: true } : {}) };

  const registry = await scopedHomeActionExecutor(scope)('registries.sources.list', {}, {
    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, signal,
  });
  if (!registry.ok) return { ok: false, code: 'failed' };
  const { sources } = registry.result as ReturnType<typeof REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.sources.list']['parse']>;
  const listings: RegistryItemSummaryV1[] = [];
  let usable = false;
  for (const entry of available) {
    if (!entry.listings.length) {
      usable = true;
      continue;
    }
    const indexUrl = readStorePublishDestinationIndexUrl(entry.destination);
    const source = indexUrl && findCommunityIndexRegistrySourceV1(sources, indexUrl);
    if (!source) {
      incomplete = true;
      continue;
    }
    usable = true;
    for (const listing of entry.listings) listings.push({ ...listing, sourceId: source.id });
  }
  if (!usable) return { ok: false, code: 'failed' };
  return { ok: true, listings, ...(incomplete ? { incomplete: true } : {}) };
}
