import { Modal } from '@/modal';
import { t } from '@/text';

import { executeSessionRenameAction } from './sessionActionExecution';

export async function promptToRenameSession(
    target: Parameters<typeof executeSessionRenameAction>[0],
    currentTitle: string,
): Promise<void> {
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
    await executeSessionRenameAction(target, title);
}
