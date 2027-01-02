import { readOfflineAutomationEventName, type AutomationPluginEventDefinitionTrigger } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { isFolderFileArrivedEventRefV1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';

import { BUNDLED_FIRST_PARTY_PLUGIN_PRESENTATION } from '@/agents/registry/generatedBundledPluginEntries';
import { resolvePluginLocalizedText } from '@/sync/domains/plugins/ui/i18n';
import { getPreferredLanguage, t } from '@/text';

export function readBundledAssignmentEventName({ pluginId, localId }: AutomationPluginEventDefinitionTrigger['eventRef']): string | null {
    const title = BUNDLED_FIRST_PARTY_PLUGIN_PRESENTATION[pluginId]?.assignmentEvents?.[localId];
    return title === undefined ? null : resolvePluginLocalizedText({ projection: null, pluginId, value: title });
}

/**
 * An Event's name while its Machine's declaration is not loaded: a built-in event by its own name (the Folder event
 * reads as its picker does, never "Folder file arrived"), any other by its humanized id. The chip and a pending
 * start's title both read it here.
 */
export function readOfflineTriggerEventName(event: AutomationPluginEventDefinitionTrigger['eventRef']): string | null {
    if (isFolderFileArrivedEventRefV1(event)) return t('workflows.triggers.summary.folderFileArrivedName');
    if (event.pluginId === 'happier.triage' && event.localId === 'task-ready') return t('plugins.triage.text.taskBecomesReady');
    return readBundledAssignmentEventName(event) ?? readOfflineAutomationEventName(event, getPreferredLanguage());
}
