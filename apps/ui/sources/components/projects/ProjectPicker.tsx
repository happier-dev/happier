import * as React from 'react';
import type { QualifiedProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { SelectionList, type SelectionListProps } from '@/components/ui/selectionList';

import { PROJECT_PICKER_THEME_SURFACE } from './projectPickerThemeSurface';
import type { ProjectPickerOption } from './useProjectPickerOptions';

type ProjectPickerProps = Omit<SelectionListProps, 'rootStep' | 'selectedOptionId' | 'themeSurface' | 'onSelect'> & Readonly<{
    projects: readonly ProjectPickerOption[];
    project: QualifiedProjectKeyV1 | null;
    clearOption?: Readonly<{ id: string; label: string; placement?: 'last' }>;
    stepId: string;
    searchPlaceholder?: string;
    pending?: boolean;
    onSelect: (project: QualifiedProjectKeyV1 | null) => void;
}>;

function optionId({ serverId, projectKey }: QualifiedProjectKeyV1): string {
    return JSON.stringify({ serverId, projectKey });
}

/** Existing Project choice rows and the same list chrome wherever a person chooses a Project. */
export function ProjectPicker({ projects, project, clearOption, stepId, searchPlaceholder, pending, onSelect, ...list }: ProjectPickerProps) {
    const byId = React.useMemo(() => new Map(projects.map(entry => [optionId(entry), entry] as const)), [projects]);
    const options = Array.from(byId, ([id, entry]) => ({
        id, label: entry.label, disabled: pending || entry.disabled,
    }));
    if (clearOption) {
        const { id, label, placement } = clearOption;
        const row = { id, label, disabled: pending };
        if (placement === 'last') options.push(row);
        else options.unshift(row);
    }
    return <SelectionList
        {...list}
        themeSurface={PROJECT_PICKER_THEME_SURFACE}
        rootStep={{ id: stepId, inputPlaceholder: searchPlaceholder, sections: [{ kind: 'static', id: 'projects', options }] }}
        selectedOptionId={project ? optionId(project) : clearOption?.placement === 'last' ? null : clearOption?.id}
        onSelect={id => {
            if (id === clearOption?.id) onSelect(null);
            const entry = byId.get(id);
            if (entry) onSelect({ serverId: entry.serverId, projectKey: entry.projectKey });
        }}
    />;
}
