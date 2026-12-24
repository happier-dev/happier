import { useSyncExternalStore } from 'react';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Modal } from '@/modal';
import { readAccountSettingsUpgradeFailure, readRetainedAccountSettingsUpgradeItems, subscribeAccountSettingsUpgradeFailure }
    from '@/sync/engine/settings/accountSettingsUpgradeOpening';
import { deleteRetainedAccountSettingsUpgradeItem } from '@/sync/engine/settings/upgradeAccountSettings';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { t, usePreferredLanguage } from '@/text';
import { accountSettingsUpgradeNoticeTranslations, retainedAccountSettingsSecretUnavailableTranslations }
    from '@/text/translations/accountSettingsUpgradeNoticeTranslations';

export function AccountSettingsUpgradeNotice() {
    const scope = useAccountSettingsScope();
    const language = usePreferredLanguage();
    const failure = useSyncExternalStore(subscribeAccountSettingsUpgradeFailure,
        () => readAccountSettingsUpgradeFailure(scope));
    const retained = useSyncExternalStore(subscribeAccountSettingsUpgradeFailure,
        () => readRetainedAccountSettingsUpgradeItems(scope));
    if (!scope || (!failure && !retained.length)) return null;
    const copy = accountSettingsUpgradeNoticeTranslations[language];
    return <>
        {failure && <SurfaceStateCard testID="account-settings-upgrade-deferred" size="line" kind="error"
            title={copy.title} reason={copy[failure]} detail={copy.retained} accessibilitySemantics="alert" />}
        {retained.map(item => <SurfaceStateCard key={`${item.kind}:${item.id}`} size="line" kind="warning"
            title={item.name} reason={item.reason === 'secret-unavailable' ? retainedAccountSettingsSecretUnavailableTranslations[language] : copy.unavailable}
            action={{ label: t('common.delete'), onPress: async () => {
                if (!await Modal.confirm(item.name, t('approvals.irreversibleNote'), {
                    cancelText: t('common.cancel'), confirmText: t('common.delete'), destructive: true,
                })) return;
                try {
                    if (await deleteRetainedAccountSettingsUpgradeItem(scope, item)) return;
                } catch { /* The item stays visible when deletion fails. */ }
                Modal.alert(t('common.error'), copy.unavailable);
            } }} />)}
    </>;
}
