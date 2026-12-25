import React from 'react';

import { LaunchProfileSaveNotice } from '@/components/settings/profiles/LaunchProfileSaveNotice';
import { SaveRefusalNotice } from '@/components/ui/surfaces/SaveRefusalNotice';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import type { CrewEditorModel } from './useCrewEditor';

export function CrewSaveNotice({ model, location, testID }: Readonly<{
    model: CrewEditorModel; location: string; testID: string;
}>) {
    const refusal = model.refusals.get(location);
    if (!refusal) return null;
    if (refusal.result.presetRefusal) return <LaunchProfileSaveNotice testID={testID} refusal={refusal.result.presetRefusal} />;
    const conflict = refusal.result.errorCode === 'version_mismatch';
    const failure = conflict ? null : presentActionExecutionFailure(refusal.result, t('crews.saveFailed'), { closedCodesOnly: true });
    return <SaveRefusalNotice testID={testID} title={failure?.reason ?? t('crews.conflict')}
        details={failure?.technicalDetails.map(detail => `${detail.label}: ${detail.value}`)}
        conflict={conflict && refusal.change ? {
            onKeepMine: () => { void model.resolveConflict(location, true); },
            onShowTheirs: () => { void model.resolveConflict(location, false); },
        } : undefined}
        onRetry={refusal.change && !conflict ? () => model.retry(location) : undefined} />;
}
