import React from 'react';

import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import type { CrewEditorModel } from './useCrewEditor';

export function CrewSaveNotice({ model, location, testID }: Readonly<{
    model: CrewEditorModel; location: string; testID: string;
}>) {
    const refusal = model.refusals.get(location);
    if (!refusal) return null;
    const conflict = refusal.result.errorCode === 'version_mismatch';
    const reason = conflict ? t('crews.conflict') : presentActionExecutionFailure(refusal.result, t('crews.saveFailed')).reason;
    return <>
        <AttentionBanner testID={testID} tone="danger" placement="inline" announce="alert" title={reason} />
        {conflict && refusal.change ? <>
            <TextLinkButton label={t('crews.keepMine')} onPress={() => { void model.resolveConflict(location, true); }} />
            <TextLinkButton label={t('crews.showTheirs')} onPress={() => { void model.resolveConflict(location, false); }} />
        </> : null}
    </>;
}
