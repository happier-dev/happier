import type { BundledFirstPartyAgentRegistrationIdentity } from './projectionFacts.ts';

export function renderCliBundledAgentRegistrationBindingsTs(
  registrations: readonly BundledFirstPartyAgentRegistrationIdentity[],
): string {
  const lines: string[] = [];
  lines.push('/** GENERATED data-only registration identities for bundled first-party Agents. */');
  lines.push("import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';");
  lines.push('');
  lines.push('export type BundledFirstPartyAgentRegistrationBinding = Readonly<{');
  lines.push('  identity: PluginContributionIdentityV1;');
  lines.push('  implementationOwnerId: string;');
  lines.push('  registrationFamily: string;');
  lines.push('}>;');
  lines.push('');
  lines.push('export const BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS: readonly BundledFirstPartyAgentRegistrationBinding[] = Object.freeze([');
  for (const registration of registrations) {
    lines.push('  Object.freeze({');
    lines.push('    identity: Object.freeze({');
    lines.push(`      pluginId: ${JSON.stringify(registration.pluginId)},`);
    lines.push(`      localId: ${JSON.stringify(registration.localId)},`);
    lines.push('    }),');
    lines.push(`    implementationOwnerId: ${JSON.stringify(registration.implementationOwnerId)},`);
    lines.push(`    registrationFamily: ${JSON.stringify(registration.registrationFamily)},`);
    lines.push('  }),');
  }
  lines.push(']);');
  lines.push('');
  return lines.join('\n');
}
