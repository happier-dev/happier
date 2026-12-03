import { Modal } from '@/modal';
import { t } from '@/text';

import { executeSessionAction } from './sessionActionExecution';
import { SESSION_ACTION_RENAME_ID } from './sessionActionIds';
import type { SessionActionTarget } from './sessionActionTypes';

export async function promptToRenameSession(target: SessionActionTarget, currentTitle: string): Promise<void> {
    if (!target.canRename) return;

    const title = await Modal.prompt(
        t('sessionInfo.renameSession'),
        t('sessionInfo.renameSessionSubtitle'),
        {
            defaultValue: currentTitle,
            placeholder: t('sessionInfo.renameSessionPlaceholder'),
            confirmText: t('common.save'),
            cancelText: t('common.cancel'),
        },
    );
    if (!title?.trim()) return;

    try {
        await executeSessionAction({ actionId: SESSION_ACTION_RENAME_ID, target, input: { title } });
    } catch (error) {
        Modal.alert(
            t('common.error'),
            error instanceof Error ? error.message : t('sessionInfo.failedToRenameSession'),
        );
    }
}
