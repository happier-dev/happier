import type { ConnectedAccountServiceKey, ConnectedServiceBindingsV2 } from '@happier-dev/protocol';
import { ConnectedServiceBindingsV2IngressSchema } from '@happier-dev/protocol/connect/connected-service-bindings';

import type { TrackedSession } from '@/daemon/types';
import { filterSuppressedConnectedServiceBindings, readSuppressedConnectedServiceKeys } from '@/providers/spawn/authorize';

import { readConnectedServiceChildSelectionsFromEnv } from './connectedServiceChildEnvironment';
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

/**
 * A saved list without the accounts this start's Provider replaced: they stay saved, but the Agent never got them.
 * A Session that got an account and chose the Provider while running still has it.
 */
export function omitAccountsReplacedAtStart(tracked: Pick<TrackedSession, 'spawnOptions'>, connectedServices: unknown): unknown {
  const suppressed = readSuppressedConnectedServiceKeys(tracked.spawnOptions?.providerBindingMetadataV1?.runtimeBindingBasis
    ?.agentSupport.authIsolation.suppressConnectedServiceIds ?? []);
  const saved = ConnectedServiceBindingsV2IngressSchema.safeParse(connectedServices);
  if (suppressed.size === 0 || !saved.success) return connectedServices;
  const given = new Set<string>(readConnectedServiceChildSelectionsFromEnv(tracked.spawnOptions?.environmentVariables ?? {})?.keys());
  return filterSuppressedConnectedServiceBindings({
    bindings: saved.data,
    suppressConnectedServiceIds: [...suppressed].flatMap(([serviceKey, serviceId]) => given.has(serviceKey) ? [] : [serviceId]),
  }).bindings ?? { v: 2, bindingsByServiceId: {} };
}

/** A saved list that is missing, unreadable or names any account never counts as "no connected accounts". */
export function namesNoConnectedAccounts(connectedServices: unknown): boolean {
  const parsed = ConnectedServiceBindingsV2IngressSchema.safeParse(connectedServices);
  return parsed.success && Object.values(parsed.data.bindingsByServiceId).every(binding => binding.source === 'native');
}

/** Keep the accepted accounts and record the brokered pool as a scope without local materialization. */
export function addObservedModelPool(
  bindingsRaw: unknown,
  pool: Readonly<{ serviceId: ConnectedAccountServiceKey; groupId: string }>,
): ConnectedServiceBindingsV2 {
  return { v: 2, bindingsByServiceId: {
    ...ConnectedServiceBindingsV2IngressSchema.safeParse(bindingsRaw).data?.bindingsByServiceId,
    [pool.serviceId]: { source: 'connected', selection: 'group', groupId: pool.groupId },
  } };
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
