import { readOfflineAutomationEventName, type AutomationPluginEventDefinitionTrigger } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { isFolderFileArrivedEventRefV1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';

import { getPreferredLanguage, t } from '@/text';

/**
 * An Event's name while its Machine's declaration is not loaded: a built-in event by its own name (the Folder event
 * reads as its picker does, never "Folder file arrived"), any other by its humanized id. The chip and a pending
 * start's title both read it here.
 */
export function readOfflineTriggerEventName(event: AutomationPluginEventDefinitionTrigger['eventRef']): string | null {
    return isFolderFileArrivedEventRefV1(event)
        ? t('workflows.triggers.summary.folderFileArrivedName')
        : readOfflineAutomationEventName(event, getPreferredLanguage());
}
