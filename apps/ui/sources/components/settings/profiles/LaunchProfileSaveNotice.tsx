import * as React from 'react';
import { isActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import { describeLaunchProfileSaveRefusal, isLaunchProfileSaveConflict, type LaunchProfileSaveRefusal } from '@/components/profiles/edit/useSaveLaunchProfile';
import { SaveRefusalNotice } from '@/components/ui/surfaces/SaveRefusalNotice';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

/** Why a Preset was not saved. The page keeps what was typed; a version saved elsewhere also offers both ways on. */
export function LaunchProfileSaveNotice({ refusal, testID, placement, onKeepMine, onShowTheirs }: Readonly<{
    refusal: LaunchProfileSaveRefusal; testID: string; placement?: 'inline' | 'page-section'; onKeepMine?: () => void; onShowTheirs?: () => void;
}>) {
    if (onShowTheirs && isLaunchProfileSaveConflict(refusal)) {
        return <SaveRefusalNotice placement={placement} testID={testID} title={t('profilesPage.saveConflictTitle')}
            description={t('profilesPage.saveConflictDescription')} conflict={{ onKeepMine, onShowTheirs }} />;
    }
    const code = describeLaunchProfileSaveRefusal(refusal);
    const title = isActionExecuteFailure(refusal) ? presentActionExecutionFailure(refusal, t('crews.saveFailed'), { closedCodesOnly: true }).reason
        : refusal.status === 'invalid' && refusal.reason === 'duplicate-name' ? code : t('crews.saveFailed');
    return <SaveRefusalNotice placement={placement} testID={testID} title={title} details={code === title ? undefined : [code]} />;
}
