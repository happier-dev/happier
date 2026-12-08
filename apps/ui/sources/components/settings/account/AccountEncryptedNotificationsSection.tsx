import * as React from 'react';

import { readAccountAttentionDeliveryPolicy } from '@happier-dev/protocol/account/settings/accountSettings';
import { readAccountNotificationPreference } from '@/components/settings/notifications/notificationPreferences';
import { SettingRow, SettingSection } from '@/components/settings/shell/SettingRow';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { Switch } from '@/components/ui/forms/Switch';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useSettingsSelector } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { ACCOUNT_SECURITY_SETTINGS } from './accountSecuritySettings';

/**
 * Shown for plaintext Accounts too: none of their notification content is end-to-end encrypted,
 * so turning it on makes every alert generic. The leaf owns the subscription so the page does not
 * re-render on notification policy edits.
 */
export const AccountEncryptedNotificationsSection = React.memo(function AccountEncryptedNotificationsSection() {
    const encryptedContentOnly = useSettingsSelector(
        settings => readAccountNotificationPreference(readAccountAttentionDeliveryPolicy(settings), 'encryptedContentOnly') === true,
        ['attentionDeliveryPolicyV1'],
    );
    const { setSetting } = useSettingActionFeedback();
    const setting = ACCOUNT_SECURITY_SETTINGS.settings.encryptedNotificationsOnly;
    return (
        <SettingSection section={ACCOUNT_SECURITY_SETTINGS.sectionRefs.notifications}>
            <ItemGroup title={t('settingsAccount.notificationsSectionTitle')}>
                <SettingRow
                    testID="settings-account-encrypted-notifications-only"
                    setting={setting}
                    rightElement={(
                        <Switch value={encryptedContentOnly}
                            onValueChange={(value) => { void setSetting(setting, Boolean(value)); }} />
                    )}
                    showChevron={false}
                />
            </ItemGroup>
        </SettingSection>
    );
});
