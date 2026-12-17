import * as React from 'react';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { MultiSelectField } from '@/components/ui/forms/dropdown/MultiSelectField';
import { Switch } from '@/components/ui/forms/Switch';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SettingAnchor, SettingRow } from '@/components/settings/shell/SettingRow';
import { SESSION_PROVIDER_LIMITS_SETTINGS } from '@/components/settings/session/sessionProviderLimitsSettings';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useSetting } from '@/sync/domains/state/storage';
import { setSessionModelRoutingHintDismissed } from '@/sync/domains/state/sessionModelRoutingHintUiState';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { isQuotaGaugeWindowMode, resolveQuotaGaugeWindowModes } from '@/sync/domains/connectedServices/quotaGaugeWindows';
import { t } from '@/text';

/** The composer gauge windows a person can choose, in menu order: one owner for this group and its summaries. */
export function buildGaugeWindowCandidates() {
    return [
        { id: 'most_constrained', title: t('settingsSession.providerUsageGauge.windowMostConstrainedTitle'), subtitle: t('settingsSession.providerUsageGauge.windowMostConstrainedSubtitle') },
        { id: 'daily', title: t('settingsSession.providerUsageGauge.windowDailyTitle'), subtitle: t('settingsSession.providerUsageGauge.windowDailySubtitle') },
        { id: 'weekly', title: t('settingsSession.providerUsageGauge.windowWeeklyTitle'), subtitle: t('settingsSession.providerUsageGauge.windowWeeklySubtitle') },
        { id: 'session', title: t('settingsSession.providerUsageGauge.windowSessionTitle'), subtitle: t('settingsSession.providerUsageGauge.windowSessionSubtitle') },
        { id: 'primary', title: t('settingsSession.providerUsageGauge.windowPrimaryTitle'), subtitle: t('settingsSession.providerUsageGauge.windowPrimarySubtitle') },
        { id: 'secondary', title: t('settingsSession.providerUsageGauge.windowSecondaryTitle'), subtitle: t('settingsSession.providerUsageGauge.windowSecondarySubtitle') },
    ] as const;
}

export const ProviderUsageGaugeSettingsGroup = React.memo(function ProviderUsageGaugeSettingsGroup() {
    const settings = SESSION_PROVIDER_LIMITS_SETTINGS.settings;
    const enabled = useFeatureEnabled('connectedServices.quotas');
    const visibility = useSetting('sessionProviderUsageGaugeMode');
    const legacyWindow = useSetting('sessionProviderUsageGaugeWindowMode');
    const windows = useSetting('sessionProviderUsageGaugeWindowModes');
    const numberWindow = useSetting('sessionProviderUsageGaugeNumberWindowMode');
    const [numberMenuOpen, setNumberMenuOpen] = React.useState(false);
    const labels = useSetting('sessionUsageGaugeLabels');
    const routingHints = useSetting('usageRoutingHintsEnabled');
    const { setSetting } = useSettingActionFeedback();
    const routingHintScope = useActiveServerAccountScope(undefined, enabled);
    const setRoutingHints = async (value: boolean) => {
        if (await setSetting(settings.routingHints, value) && value && routingHintScope) {
            setSessionModelRoutingHintDismissed(routingHintScope, false);
        }
    };
    const selectedIds = resolveQuotaGaugeWindowModes(windows, legacyWindow);
    const visible = visibility !== 'hidden';
    const candidates = buildGaugeWindowCandidates();
    if (!enabled) return null;
    return <ItemGroup title={t('settingsSession.providerUsageGauge.title')} description={t('settingsSession.providerUsageGauge.footer')}>
        <SettingRow
            setting={settings.gaugeVisible}
            testID="settings-session-providerUsageGauge-visibility"
            subtitle={visible ? t('settingsSession.providerUsageGauge.visibilityEnabledSubtitle') : t('settingsSession.providerUsageGauge.visibilityHiddenSubtitle')}
            rightElement={<Switch testID="settings-session-providerUsageGauge-visibility-toggle" value={visible} onValueChange={(next) => { void setSetting(settings.gaugeVisible, next ? 'auto' : 'hidden'); }} />}
            showChevron={false}
            onPress={() => { void setSetting(settings.gaugeVisible, visible ? 'hidden' : 'auto'); }}
        />
        <SettingAnchor setting={settings.gaugeWindow}>
            <MultiSelectField
                testID="settings-session-providerUsageGauge-window-trigger"
                title={t(settings.gaugeWindow.titleKey)}
                candidates={candidates}
                selectedIds={selectedIds}
                onCommit={(ids) => { void setSetting(settings.gaugeWindow, resolveQuotaGaugeWindowModes(ids.filter(isQuotaGaugeWindowMode))); }}
                subtitle={() => candidates.filter((candidate) => selectedIds.includes(candidate.id)).map((candidate) => candidate.title).join(' + ')}
                emptySubtitle={t('common.unavailable')}
                searchPlaceholder={t('settingsSession.providerUsageGauge.windowTitle')}
                optionTestIDPrefix="settings-session-providerUsageGauge-window"
                minimumSelected={1}
                exclusiveId="most_constrained"
            />
        </SettingAnchor>
        <SettingAnchor setting={settings.gaugeNumber}>
            <DropdownMenu
                testID="settings-session-providerUsageGauge-number"
                open={numberMenuOpen}
                onOpenChange={setNumberMenuOpen}
                variant="selectable"
                rowKind="item"
                selectedId={numberWindow}
                items={candidates.map((candidate) => ({ ...candidate, testID: `settings-session-providerUsageGauge-number:${candidate.id}` }))}
                onSelect={(id) => {
                    setNumberMenuOpen(false);
                    if (isQuotaGaugeWindowMode(id)) void setSetting(settings.gaugeNumber, id);
                }}
                itemTrigger={{
                    title: t(settings.gaugeNumber.titleKey),
                    subtitle: t('settingsSession.providerUsageGauge.numberSubtitle'),
                    showSelectedSubtitle: false,
                    itemProps: { testID: 'settings-session-providerUsageGauge-number-trigger' },
                }}
            />
        </SettingAnchor>
        <SettingRow
            setting={settings.gaugeLabels}
            testID="settings-session-providerUsageGauge-labels"
            subtitle={t('settingsSession.providerUsageGauge.labelsSubtitle')}
            rightElement={<Switch testID="settings-session-providerUsageGauge-labels-toggle" value={labels === true} onValueChange={(next) => { void setSetting(settings.gaugeLabels, next); }} />}
            showChevron={false}
            onPress={() => { void setSetting(settings.gaugeLabels, labels !== true); }}
        />
        <SettingRow
            setting={settings.routingHints}
            testID="settings-session-providerUsageGauge-routingHints"
            subtitle={t('usage.board.plans.routingHintsSettingSubtitle')}
            rightElement={<Switch testID="settings-session-providerUsageGauge-routingHints-toggle" value={routingHints !== false} onValueChange={value => { void setRoutingHints(value); }} />}
            showChevron={false}
            onPress={() => { void setRoutingHints(routingHints === false); }}
        />
    </ItemGroup>;
});
