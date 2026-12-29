import * as React from 'react';
import type { AutomationSessionLifecycleSubjectV1 } from '@happier-dev/protocol/automations/automationSessionLifecycle';

import { useProjectPickerOptions } from '@/components/projects/useProjectPickerOptions';
import { useMachineDisplayNamesById } from '@/sync/store/hooks';

/** The names a Session trigger's saved Machine or Project goes by; a saved subject carries only its identity. */
export function useSessionLifecycleScopeNames(
    subjects: readonly (AutomationSessionLifecycleSubjectV1 | undefined)[],
    serverId: string | null,
): (subject: AutomationSessionLifecycleSubjectV1 | undefined) => string | undefined {
    const machineNames = useMachineDisplayNamesById(
        subjects.map(subject => subject?.kind === 'machine' ? subject.machineId : undefined), { serverId: serverId ?? undefined });
    const projects = useProjectPickerOptions(subjects.some(subject => subject?.kind === 'project'), serverId);
    return React.useCallback(subject => {
        if (subject?.kind === 'machine') return machineNames[subject.machineId];
        if (subject?.kind === 'project') return projects.find(project => project.projectKey === subject.projectKey)?.label;
        return undefined;
    }, [machineNames, projects]);
}
