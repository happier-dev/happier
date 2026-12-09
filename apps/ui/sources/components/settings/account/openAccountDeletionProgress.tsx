import * as React from 'react';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { t } from '@/text';

function AccountDeletionProgress(_props: CustomModalInjectedProps): React.ReactElement {
    return <SurfaceStateCard kind="loading" size="card"
        title={t('settingsAccount.deleteAccountPendingTitle')}
        reason={t('settingsAccount.deleteAccountPendingBody')} />;
}

/** The admitted Auth mutation owns this wait, including its failure and local teardown. */
export function openAccountDeletionProgress(): () => void {
    const id = Modal.show({
        component: AccountDeletionProgress,
        chrome: { kind: 'card', header: 'none', title: t('settingsAccount.deleteAccountPendingTitle'), phonePresentation: 'sheet' },
        closeOnBackdrop: false,
    });
    return () => Modal.hide(id);
}
