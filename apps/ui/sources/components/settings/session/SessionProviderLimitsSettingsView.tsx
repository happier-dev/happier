import { resolveAutomaticUsageLimitWait } from '@happier-dev/protocol/teams/managedDefaults';
import { ProviderUsageGaugeSettingsGroup } from '@/components/settings/connectedServices/ProviderUsageGaugeSettingsGroup';
import { UsageCapacityAlertsSettingsGroup } from './UsageCapacityAlertsSettingsGroup';
import * as React from 'react';

import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SettingTextInput } from '@/components/settings/shell/SettingTextInput';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { t } from '@/text';
import { useSetting } from '@/sync/domains/state/storage';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { SettingAnchor, SettingSection, SettingRow } from '@/components/settings/shell/SettingRow';
import { WorkSettingRow } from '@/components/settings/levels/WorkSettingRow';
import { SESSION_PROVIDER_LIMITS_SETTINGS } from '@/components/settings/session/sessionProviderLimitsSettings';

const ME = { kind: 'me' } as const;

export const SessionProviderLimitsSettingsView = React.memo(function SessionProviderLimitsSettingsView() {
    const popoverBoundaryRef = React.useRef<any>(null);
    const usageLimitRecoveryEnabled = useFeatureEnabled('sessions.usageLimitRecovery');
    const connectedServiceQuotasEnabled = useFeatureEnabled('connectedServices.quotas');
    const usageLimitRecoverySettings = useSetting('usageLimitRecoverySettingsV1');
    // Once you chose for an account's limit, the older switch decides nothing.
    const choseForLimit = useSetting('usageLimitRecoveryPreference') !== 'inherit';
    const { setSetting } = useSettingActionFeedback();
    const usageLimitRecoveryAutoWait = resolveAutomaticUsageLimitWait(usageLimitRecoverySettings?.mode);
    const usageLimitRecoveryResumePromptMode =
        usageLimitRecoverySettings?.resumePromptMode === 'off' || usageLimitRecoverySettings?.resumePromptMode === 'custom'
            ? usageLimitRecoverySettings.resumePromptMode
            : 'standard';
    const usageLimitRecoveryCustomResumePrompt = usageLimitRecoverySettings?.customResumePrompt ?? '';

    return (
        <ItemList ref={popoverBoundaryRef} style={{ paddingTop: 0 }}>
            <SettingsPageHeader description={t('settingsSessionPages.providerLimits.pageDescription')} />
            {usageLimitRecoveryEnabled ? (
                <SettingSection section={SESSION_PROVIDER_LIMITS_SETTINGS.sectionRefs.usageLimitRecovery}>
                    <ItemGroup
                        title={t('settingsSession.usageLimitRecovery.title')}
                        description={t('settingsSessionPages.providerLimits.recoveryDescription')}
                    >
                        <SettingAnchor setting={SESSION_PROVIDER_LIMITS_SETTINGS.settings.usageLimitRecoveryPreference}>
                            <WorkSettingRow id="usageLimitRecoveryPreference" testID="settings-session-account-limit" place={ME} popoverBoundaryRef={popoverBoundaryRef} />
                        </SettingAnchor>
                        {choseForLimit ? null : <SettingRow
                            setting={SESSION_PROVIDER_LIMITS_SETTINGS.settings.autoWait}
                            testID="settings-session-usage-limit-recovery"
                            subtitle={t(usageLimitRecoveryAutoWait
                                ? 'settingsSession.usageLimitRecovery.autoWaitEnabledSubtitle'
                                : 'settingsSession.usageLimitRecovery.autoWaitDisabledSubtitle')}
                            rightElement={<Switch value={usageLimitRecoveryAutoWait} onValueChange={(next) => { void setSetting(SESSION_PROVIDER_LIMITS_SETTINGS.settings.autoWait, next); }} />}
                            showChevron={false}
                            onPress={() => { void setSetting(SESSION_PROVIDER_LIMITS_SETTINGS.settings.autoWait, !usageLimitRecoveryAutoWait); }}
                        />}
                        <SettingAnchor setting={SESSION_PROVIDER_LIMITS_SETTINGS.settings.resumePrompt}>
                            <SegmentedChoiceItem<'standard' | 'custom' | 'off'>
                                subtitleLines={0}
                                testID="settings-session-usage-limit-recovery-resume-prompt"
                                testIDPrefix="settings-session-usage-limit-recovery-resume-prompt"
                                title={t(SESSION_PROVIDER_LIMITS_SETTINGS.settings.resumePrompt.titleKey)}
                                options={[
                                    { id: 'standard', label: t('settingsSession.usageLimitRecovery.resumePromptStandardTitle'), description: t('settingsSession.usageLimitRecovery.resumePromptStandardSubtitle') },
                                    { id: 'custom', label: t('settingsSessionPages.providerLimits.resumePromptCustom'), description: t('settingsSession.usageLimitRecovery.resumePromptCustomSubtitle') },
                                    { id: 'off', label: t('settingsSession.usageLimitRecovery.resumePromptOffTitle'), description: t('settingsSession.usageLimitRecovery.resumePromptOffSubtitle') },
                                ]}
                                value={usageLimitRecoveryResumePromptMode}
                                onChange={(id) => { void setSetting(SESSION_PROVIDER_LIMITS_SETTINGS.settings.resumePrompt, id); }}
                            />
                        </SettingAnchor>
                        {usageLimitRecoveryResumePromptMode === 'custom' ? (
                            <SettingAnchor setting={SESSION_PROVIDER_LIMITS_SETTINGS.settings.customResumePrompt}><Item
                                testID="settings-session-usageLimitRecovery-customResumePrompt"
                                title={t('settingsSession.usageLimitRecovery.customResumePromptTitle')}
                                accessoryLayout="stacked"
                                showChevron={false}
                                rightElement={(
                                    <SettingTextInput
                                        testID="settings-session-usageLimitRecovery-customResumePrompt-input"
                                        accessibilityLabel={t('settingsSession.usageLimitRecovery.customResumePromptTitle')}
                                        value={usageLimitRecoveryCustomResumePrompt}
                                        normalize={draft => draft.trim()}
                                        onCommit={draft => setSetting(SESSION_PROVIDER_LIMITS_SETTINGS.settings.customResumePrompt, draft)}
                                        placeholder={t('settingsSession.usageLimitRecovery.customResumePromptPlaceholder')}
                                        autoCapitalize="sentences"
                                        multiline
                                        minLines={2}
                                    />
                                )}
                            /></SettingAnchor>
                        ) : null}
                    </ItemGroup>
                </SettingSection>
            ) : null}
            <ProviderUsageGaugeSettingsGroup />
            <UsageCapacityAlertsSettingsGroup />
            {!usageLimitRecoveryEnabled && !connectedServiceQuotasEnabled ? (
                <ItemGroup>
                    <Item
                        testID="settings-session-provider-limits-unavailable"
                        title={t('settingsSessionPages.providerLimits.unavailableTitle')}
                        subtitle={t('settingsSessionPages.providerLimits.unavailableDescription')}
                        subtitleLines={0}
                        showChevron={false}
                    />
                </ItemGroup>
            ) : null}
        </ItemList>
    );
});

export default SessionProviderLimitsSettingsView;
