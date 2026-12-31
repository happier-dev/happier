import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { normalizePluginActionInputHintsV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { BUNDLED_MACHINE_PROVISIONER_DECLARATIONS } from '@/agents/registry/generatedBundledPluginEntries';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

/** A machine provider as this Account's plugins declare it, else as the App ships it: its title, billing and size fields. */
export function readUiMachineProvisionerDeclaration(provider: PluginContributionIdentityV1, accountLifetime: ServerAccountScopeLifetime | null) {
    const contributes = !accountLifetime?.isCurrent() ? undefined : readPluginAccountAvailability(accountLifetime.scope)
        .readCurrentAccountExecutionDeclarations().find(selected => selected.manifest.id === provider.pluginId)?.manifest.contributes;
    const descriptor = contributes?.machineProvisioners?.find(candidate => candidate.id === provider.localId)
        ?? BUNDLED_MACHINE_PROVISIONER_DECLARATIONS[buildQualifiedPluginContributionKey(provider)]?.descriptor;
    if (!descriptor) return null;
    const inputHints = normalizePluginActionInputHintsV2(contributes?.actions?.find(action => action.id === descriptor.actions.options)?.inputHints);
    return { descriptor, ...(inputHints ? { inputHints } : {}) };
}
