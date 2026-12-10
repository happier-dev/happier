import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { PluginSurfaceProjectionDemand } from '@/components/plugins/surfaces/PluginSurfaceProjectionDemand';
import { useCollectionColumnPreferences } from '@/components/ui/lists/collection/useCollectionColumnPreferences';
import { LIST_EXTENSION_PROJECTION_SECTIONS } from '@/sync/domains/plugins/ui/projectionSections';
import { EMPTY_NAVIGATION_PLACEMENT_PREFERENCES } from '@/sync/domains/settings/navigationPlacement';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { useSettingsSelector } from '@/sync/store/settingsReadHooks';

export const WORKFLOWS_COLLECTION_ID = 'workflows.library';
export const WORKFLOW_RUNS_COLLECTION_ID = 'workflows.runs';

export function WorkflowListExtensionDemand({ observeOnly = false }: Readonly<{ observeOnly?: boolean }>) {
    const scope = useActiveServerAccountScopeLifetime()?.scope;
    return scope ? <PluginSurfaceProjectionDemand accountScope={scope} sections={LIST_EXTENSION_PROJECTION_SECTIONS}
        observeInventoryOnly={observeOnly} /> : null;
}

export function ConfiguredWorkflowListExtensionDemand({ kind }: Readonly<{ kind: 'workflow' | 'workflowRun' }>) {
    const collectionId = kind === 'workflow' ? WORKFLOWS_COLLECTION_ID : WORKFLOW_RUNS_COLLECTION_ID;
    const columns = useCollectionColumnPreferences(collectionId) ?? EMPTY_NAVIGATION_PLACEMENT_PREFERENCES;
    const hasPluginDetails = useSettingsSelector(settings =>
        Object.entries(settings.collectionDisplayPreferencesV1[kind]?.details ?? {}).some(([id, shown]) =>
            shown && parseQualifiedPluginContributionKey(id) !== null), ['collectionDisplayPreferencesV1'], `${collectionId}:pluginDetails`);
    const hasPluginColumns = Object.entries(columns.placements).some(([id, placement]) =>
        placement === 'pinned' && parseQualifiedPluginContributionKey(id) !== null);
    return <WorkflowListExtensionDemand observeOnly={!hasPluginDetails && !hasPluginColumns} />;
}
