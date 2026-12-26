import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
import type { AutomationPluginEventOccurrenceEvidenceV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { isFolderFileArrivedEventRefV1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';
import { formatHappierDuration } from '@happier-dev/plugin-ui/presentation';
import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';

import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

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
