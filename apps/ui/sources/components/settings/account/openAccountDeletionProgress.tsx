import * as React from 'react';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { t } from '@/text';

type DeletionPresentation = Pick<React.ComponentProps<typeof SurfaceStateCard>,
    'kind' | 'title' | 'reason' | 'action' | 'secondaryAction'>;

function AccountDeletionProgress({ setChrome, ...presentation }: CustomModalInjectedProps & DeletionPresentation): React.ReactElement {
    React.useEffect(() => {
        setChrome?.({ kind: 'card', header: 'none', title: presentation.title, phonePresentation: 'sheet' });
    }, [presentation.title, setChrome]);
    return <SurfaceStateCard {...presentation} size="card" accessibilitySemantics="status" testID="account-deletion-feedback" />;
}

/** Auth owns the mutation; one modal projects its pending and terminal outcomes. */
export function openAccountDeletionProgress() {
    const pending: DeletionPresentation = { kind: 'loading',
        title: t('settingsAccount.deleteAccountPendingTitle'), reason: t('settingsAccount.deleteAccountPendingBody'),
        action: undefined, secondaryAction: undefined };
    const id = Modal.show({
        host: 'root',
        component: AccountDeletionProgress,
        props: pending,
        chrome: { kind: 'card', header: 'none', title: pending.title, phonePresentation: 'sheet' },
        dismissible: false,
        closeOnBackdrop: false,
    });
    const close = () => Modal.hide(id);
    const update = (presentation: DeletionPresentation) => Modal.update(id, presentation);
    return { close, update, pending: () => update(pending) };
}
