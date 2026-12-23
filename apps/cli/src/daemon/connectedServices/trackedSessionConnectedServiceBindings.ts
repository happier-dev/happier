import type { ConnectedAccountServiceKey } from '@happier-dev/protocol';
import { ConnectedServiceBindingsV2IngressSchema } from '@happier-dev/protocol/connect/connected-service-bindings';

import type { TrackedSession } from '@/daemon/types';

import { parseConnectedServiceBindingSelections } from './parseConnectedServicesBindings';

type TrackedConnectedServiceBindingSource = Pick<
  TrackedSession,
  'happySessionMetadataFromLocalWebhook' | 'spawnOptions'
>;

export function resolveTrackedConnectedServiceBindingsRaw(
  tracked: TrackedConnectedServiceBindingSource,
): unknown {
  return tracked.spawnOptions?.connectedServices ?? tracked.happySessionMetadataFromLocalWebhook?.connectedServices;
}

/** A saved list that is missing, unreadable or names any account never counts as "no connected accounts". */
export function namesNoConnectedAccounts(connectedServices: unknown): boolean {
  const parsed = ConnectedServiceBindingsV2IngressSchema.safeParse(connectedServices);
  return parsed.success && Object.values(parsed.data.bindingsByServiceId).every(binding => binding.source === 'native');
}

export function hasTrackedConnectedServiceGroupBinding(input: Readonly<{
  tracked: TrackedConnectedServiceBindingSource;
  serviceId: ConnectedAccountServiceKey;
  groupId: string;
}>): boolean {
  return parseConnectedServiceBindingSelections(resolveTrackedConnectedServiceBindingsRaw(input.tracked))
    .some((selection) => (
      selection.kind === 'group'
      && selection.serviceId === input.serviceId
      && selection.groupId === input.groupId
    ));
}
