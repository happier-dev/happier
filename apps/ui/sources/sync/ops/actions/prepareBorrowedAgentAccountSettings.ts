import { resolveBundledAgentIdFromContributionIdentity } from '@happier-dev/agents/runtime/identity/routing';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { compilePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { buildQualifiedPluginContributionKey, qualifyPluginContributionReferenceV1, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { createStablePluginSettingsModels } from '@happier-dev/protocol/plugins/contributions/ui';
import { resolveAdmittedAgentAccountSettingsV1, type AdmittedAgentAccountSettingsV1 } from '@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1';
import type { LeveledSettingNearerLayerV1 } from '@happier-dev/protocol/teams/managedDefaults';

import { readUnavailableAgentAccountMember, type MountedAgentAccountSettingsSource } from '@/agents/registry/agentScopedPluginSettingsDeclarations';
import { BUNDLED_CANONICAL_AGENT_DECLARATIONS } from '@/agents/registry/generatedBundledPluginEntries';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

type CreationDefaults = NonNullable<ActionExecutorContext['sessionCreationDefaults']>;

/** Prepare the selected Agent's value before a start crosses into somebody else's installation. */
export async function prepareBorrowedAgentAccountSettings(params: Readonly<{
    scope: ServerAccountScope;
    agent: PluginContributionIdentityV1;
    defaults: CreationDefaults;
    nearer?: readonly LeveledSettingNearerLayerV1[];
    mounted?: MountedAgentAccountSettingsSource;
}>): Promise<AdmittedAgentAccountSettingsV1 | undefined> {
    const { scope, agent, defaults, mounted } = params;
    const agentKey = buildQualifiedPluginContributionKey(agent);
    const exactMounted = mounted && mounted.lifetime.isCurrent() && areServerAccountScopesEqual(mounted.lifetime.scope, scope)
        && buildQualifiedPluginContributionKey(mounted.agent) === agentKey ? mounted : undefined;
    let fields = exactMounted?.fields;
    if (!fields) {
        const pluginId = agent.pluginId;
        const declaration = readPluginAccountAvailability(scope).readCurrentSettingsDeclaration({ pluginId });
        const bundledAgentId = resolveBundledAgentIdFromContributionIdentity(agent);
        const contributions = declaration.kind === 'available' ? declaration.declaration.contributes.settings
            : bundledAgentId ? BUNDLED_CANONICAL_AGENT_DECLARATIONS[bundledAgentId]?.accountSettings : undefined;
        const selected = contributions?.filter(contribution => contribution.scope === 'account' && contribution.target.kind === 'agent'
            && buildQualifiedPluginContributionKey(qualifyPluginContributionReferenceV1(contribution.target.agent, pluginId)) === agentKey);
        if (!selected?.some(contribution => contribution.fields.some(field => field.levels?.scope === 'agent'))) return undefined;
        fields = createStablePluginSettingsModels({ pluginId, contributions: selected }).get('account')?.fields;
    }
    if (!fields?.length) return undefined;

    return resolveAdmittedAgentAccountSettingsV1({ agent, fields, managed: defaults.context, nearer: params.nearer ?? defaults.nearerSettings,
        compile: compilePluginJsonSchema, readMember: exactMounted?.readMember ?? readUnavailableAgentAccountMember });
}
