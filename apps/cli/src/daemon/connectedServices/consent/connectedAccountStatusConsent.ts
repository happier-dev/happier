import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { hasConnectedAccountUsageReadsSwitch, resolveConnectedAccountUsageReadsEnabled, usesQualifiedAccountUsageReads } from '@happier-dev/protocol/connect/connectedAccountUsageReads';
import type { ConnectedAccountStatusConsent } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import {
  buildQualifiedPluginContributionKey,
  qualifyPluginContributionReferenceV1,
  type PluginContributionIdentityV1,
} from '@happier-dev/protocol/plugins/contribution-identity';

import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';

export type ConnectedAccountStatusConsentContext = Readonly<{
  service: PluginContributionIdentityV1;
  /** The declared consent notice: reads are off by default and pool membership consents. Null for a default-on usage reader. */
  consent: ConnectedAccountStatusConsent | null;
  accountScoped?: true;
  /** Agents whose declarations use the service; their earlier per-Agent account-status values still answer. */
  agents: readonly PluginContributionIdentityV1[];
}>;

/**
 * The service's "Read account usage" gate, or null when the service neither reads usage (`usage`
 * capability) nor declares consent. Derived from the descriptor and the Agent declarations that
 * use the service.
 */
export function resolveConnectedAccountStatusConsentContext(
  registry: Pick<ResolvedContributionRegistry, 'agents' | 'connectedAccountDescriptorsById'>,
  service: PluginContributionIdentityV1,
): ConnectedAccountStatusConsentContext | null {
  const serviceKey = buildQualifiedPluginContributionKey(service);
  const definition = registry.connectedAccountDescriptorsById?.get(serviceKey)?.definition;
  if (!hasConnectedAccountUsageReadsSwitch(definition)) return null;
  const agents = (registry.agents ?? []).flatMap((agent) => {
    const identity = agent.identity;
    const purposes = agent.richDefinition?.definition.connectedAccounts ?? [];
    return identity && purposes.some((purpose) =>
      buildQualifiedPluginContributionKey(qualifyPluginContributionReferenceV1(purpose.service, identity.pluginId)) === serviceKey)
      ? [identity] : [];
  });
  return {
    service,
    consent: definition?.accountStatusConsent ?? null,
    ...(usesQualifiedAccountUsageReads(service, definition?.accountStatusConsent, definition?.authentication?.modes)
      ? { accountScoped: true as const } : {}),
    agents,
  };
}

/**
 * The host's one answer to "may Happier read this account's provider status" (usage, verification
 * lookups) and use it for rotation: the service's "Read account usage" switch, or, for a
 * consent-declaring service only, pool membership. For a default-on service, off stops reads for
 * pool members too. Runtime-event snapshots are not reads. Services without a gate are readable.
 */
export function isConnectedAccountStatusConsented(input: Readonly<{
  context: ConnectedAccountStatusConsentContext | null;
  accountId?: string;
  poolMember: boolean;
  accountSettings: unknown;
}>): boolean {
  if (!input.context) return true;
  if (input.context.accountScoped && input.accountId === undefined) return false;
  if (!input.context.accountScoped && input.context.consent && input.poolMember) return true;
  return resolveConnectedAccountUsageReadsEnabled({
    service: input.context.service,
    accountId: input.context.accountScoped ? input.accountId : undefined,
    consentRequired: input.context.consent !== null,
    consentAgentTargets: input.context.agents.map((identity) => buildBackendTargetKeyV2({ kind: 'agent', identity })),
    accountSettings: input.accountSettings,
  });
}
