import * as React from 'react';

import { useArtifactTitleProjections } from '@/components/artifacts/useArtifactTitleProjections';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { t } from '@/text';

import { HostedDataViewPicker } from '../triggers/HostedDataViewPicker';
import { useWorkflowAccountLifetime } from '../workflowAccountScope';

export function useWorkflowDataViewLifetime() {
    const lifetime = useWorkflowAccountLifetime();
    return React.useMemo(() => lifetime === undefined ? captureActiveServerAccountScopeLifetime() : lifetime, [lifetime]);
}

export function WorkflowDataViewValue({ artifactId, picker }: Readonly<{
    artifactId: string | null;
    picker?: Readonly<{ testID: string; rowLabel?: string; access?: 'readable' | 'owner'; onChange: (artifactId: string) => void }>;
}>) {
    const lifetime = useWorkflowDataViewLifetime();
    const [title] = useArtifactTitleProjections(lifetime?.scope ?? null, artifactId === null ? [] : [artifactId]);
    const label = title ?? t('workflows.triggers.hosted.view');
    return picker === undefined ? <>{label}</> : <HostedDataViewPicker testID={picker.testID} rowLabel={picker.rowLabel} accountLifetime={lifetime}
        access={picker.access} selected={artifactId === null ? null : { artifactId, title: label }}
        onChange={view => { if (lifetime?.isCurrent()) picker.onChange(view.artifactId); }} />;
}
