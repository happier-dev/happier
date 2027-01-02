import type { PluginTranslate } from '@happier-dev/plugin-ui/actionSettlement';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { INTERNAL_TASK_SOURCE_LABEL_V1, INTERNAL_TASK_SOURCE_V1, readInternalTaskSourceNameV1, isInternalTaskReferenceV1 } from '../internalTasks/identity.js';

export function readTriageStartTaskSourceLabelV1(text: PluginTranslate): string {
    return readInternalTaskSourceNameV1(INTERNAL_TASK_SOURCE_V1, text) ?? INTERNAL_TASK_SOURCE_LABEL_V1;
}

/** Freeze the person's label with the press, including the Task created when taking an outside issue. */
export function presentTriageStartEntryV1<Entry extends Readonly<{
    entryRef: TriageEntryRefV1;
    display: { scopeLabel: string };
    presentation: { label: string; description?: string };
}>>(entry: Entry, taskSourceLabel: string): Entry {
    const internal = isInternalTaskReferenceV1(entry.entryRef);
    return {
        ...entry,
        display: { ...entry.display, ...(internal ? { scopeLabel: taskSourceLabel } : {}),
            ...(taskSourceLabel === INTERNAL_TASK_SOURCE_LABEL_V1 ? {} : { taskSourceLabel }) },
        presentation: internal ? { ...entry.presentation, description: taskSourceLabel } : entry.presentation,
    };
}
