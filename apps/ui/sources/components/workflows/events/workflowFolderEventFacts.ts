import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
import type { AutomationPluginEventOccurrenceEvidenceV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { isFolderFileArrivedEventRefV1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';
import type { AutomationPluginEventDefinitionTrigger } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { WorkflowProjectTargetV1Schema } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { formatHappierDuration } from '@happier-dev/plugin-ui/presentation';
import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';

import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

/** Folder arrivals provide relative paths, so the starter runs in the observer's folder. */
export function readWorkflowFolderWatchProject({ eventRef, sourceConfig, observationTransport }: Pick<
    AutomationPluginEventDefinitionTrigger, 'eventRef' | 'sourceConfig' | 'observationTransport'
>) {
    if (!isFolderFileArrivedEventRefV1(eventRef) || observationTransport.kind !== 'checkpointedPull' || !isJsonObject(sourceConfig)) return null;
    const project = WorkflowProjectTargetV1Schema.safeParse({
        machineId: observationTransport.watcherMaterializationRef.machineId,
        directory: sourceConfig.directoryPath,
    });
    return project.success ? project.data : null;
}

export function readWorkflowFolderEventFacts({
    eventRef, payload,
}: Pick<AutomationPluginEventOccurrenceEvidenceV1, 'eventRef' | 'payload'>) {
    if (!isFolderFileArrivedEventRefV1(eventRef) || !isJsonObject(payload)) return null;
    return {
        file: typeof payload.relativePath === 'string' ? payload.relativePath : undefined,
        size: typeof payload.sizeBytes === 'number' ? formatAppDataBytes(payload.sizeBytes, { kind: 'storage' }) : undefined,
        settlingWindow: typeof payload.settleMs === 'number' ? formatHappierDuration(payload.settleMs, getAppFormattingLocale()) : undefined,
        arrived: typeof payload.arrivedAt === 'number' ? formatAsOfTime(payload.arrivedAt) : undefined,
    };
}
