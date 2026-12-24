import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol';
import { ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { QualifiedConnectedAccountPurposeBindingV1 } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { SessionModelRef } from '@happier-dev/protocol/providers/selection/v2';

import { filterSuppressedConnectedServiceBindings } from '@/providers/spawn/authorize';

/**
 * The accounts a child Run inherits. The applied list leaves out an account the Provider signs in with instead
 * of the Agent, but a child that inherits a pool as its model needs that account to run on.
 */
export function projectAppliedChildConnectedServices(input: Readonly<{
  applied: ConnectedServiceBindingsV2;
  suppressConnectedServiceIds: readonly string[];
  modelSelection: SessionModelRef | null;
  /** The person's own account the model runs through. Absent while a shared Team account of their pool pays. */
  modelAccount?: QualifiedConnectedAccountPurposeBindingV1['target'];
  metadata: Readonly<{ connectedServices?: unknown }> | null | undefined;
}>): ConnectedServiceBindingsV2 | null {
  const { bindings } = filterSuppressedConnectedServiceBindings({
    bindings: input.applied, suppressConnectedServiceIds: input.suppressConnectedServiceIds });
  const { modelSelection, modelAccount } = input;
  if (!modelSelection || !('source' in modelSelection) || modelSelection.source !== 'connected_account') return bindings;
  const saved = ConnectedServiceBindingsV2Schema.safeParse(input.metadata?.connectedServices);
  if (!saved.success) return bindings;
  const modelService = modelAccount && buildQualifiedPluginContributionKey(modelAccount.kind === 'group' ? modelAccount.service : modelAccount.account.service);
  const left = Object.entries(saved.data.bindingsByServiceId)
    .filter(([service, binding]) => binding.source === 'connected' && !bindings?.bindingsByServiceId[service]
      && (modelService ? service === modelService : binding.selection === 'group'));
  return left.length ? { v: 2, bindingsByServiceId: { ...bindings?.bindingsByServiceId, ...Object.fromEntries(left) } } : bindings;
}
