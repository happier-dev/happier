import * as React from 'react';
import { isActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import { describeLaunchProfileSaveRefusal, isLaunchProfileSaveConflict, type LaunchProfileSaveRefusal } from '@/components/profiles/edit/useSaveLaunchProfile';
import { SaveRefusalNotice } from '@/components/ui/surfaces/SaveRefusalNotice';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

/** The refusal in one sentence, for a notice or for the dialog that asked for the name. */
export function launchProfileSaveRefusalReason(refusal: LaunchProfileSaveRefusal): string {
    if (isActionExecuteFailure(refusal)) return presentActionExecutionFailure(refusal, t('crews.saveFailed'), { closedCodesOnly: true }).reason;
    return refusal.status === 'invalid' && refusal.reason === 'duplicate-name' ? describeLaunchProfileSaveRefusal(refusal) : t('crews.saveFailed');
}

/** Why a Preset was not saved. The page keeps what was typed; a version saved elsewhere also offers both ways on. */
export function LaunchProfileSaveNotice({ refusal, testID, placement, onKeepMine, onShowTheirs }: Readonly<{
    refusal: LaunchProfileSaveRefusal; testID: string; placement?: 'inline' | 'page-section'; onKeepMine?: () => void; onShowTheirs?: () => void;
}>) {
    if (onShowTheirs && isLaunchProfileSaveConflict(refusal)) {
        return <SaveRefusalNotice placement={placement} testID={testID} title={t('profilesPage.saveConflictTitle')}
            description={t('profilesPage.saveConflictDescription')} conflict={{ onKeepMine, onShowTheirs }} />;
    }
    const code = describeLaunchProfileSaveRefusal(refusal);
    const title = launchProfileSaveRefusalReason(refusal);
    return <SaveRefusalNotice placement={placement} testID={testID} title={title} details={code === title ? undefined : [code]} />;
}
