import * as React from 'react';
import { Platform } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { Switch } from '@/components/ui/forms/Switch';
import { SelectionTiles } from '@/components/ui/forms/SelectionTiles';
import { Item } from '@/components/ui/lists/Item';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { openComposerPlacementCustomizer } from '@/components/sessions/agentInput/components/openComposerPlacementCustomizer';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { t, type TranslationKeyNoParams } from '@/text';
import { useLocalSettingMutable, useSetting, useSettingMutable } from '@/sync/domains/state/storage';
import { useComposerKeepsFocusAfterSend } from '@/components/sessions/agentInput/hooks/useComposerKeepsFocusAfterSend';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { readComposerBannerCollapse, useComposerBannerCollapseRecord, writeComposerBannerCollapse } from '@/sync/domains/state/composerBannerUiState';
import { clearExplicitlyCollapsedComposerBanners, getExplicitlyCollapsedComposerBannerKinds } from '@/components/sessions/composerBanners/composerBannerCollapse';
import { resolveSessionBusySendBehavior, type SessionBusySendBehavior } from '@happier-dev/protocol/actions/settings/accountSettingBindings';
import type { NewSessionAfterSendMode, NewSessionPresentationModeV1 } from '@/sync/domains/settings/registry/account/accountSessionCreationSettingDefinitions';
import {
    SESSION_INACTIVE_RESUME_POLICY_VALUES,
    type SessionInactiveResumePolicy,
    type SessionPendingQueueDrainMode,
} from '@happier-dev/protocol/account/settings/accountSettings';
import type { NonSteerableSendPrompt } from '@/sync/domains/session/control/submitMode';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { SettingAnchor, SettingRow } from '@/components/settings/shell/SettingRow';
import { settingRendersOnHost } from '@/components/settings/catalog/settingDeclarations';
import { SESSION_COMPOSER_SETTINGS } from '@/components/settings/session/sessionComposerSettings';
import { ComposerActionBarPreview, ComposerChipDensityPreview } from '@/components/settings/session/SessionSettingPreviews';

type PendingQueueDeliveryTiming = 'after_foreground_ready' | 'after_runtime_idle';
type AgentInputHistoryScope = 'perSession' | 'global';
type ActionBarLayout = 'auto' | 'wrap' | 'scroll';
type ChipDensity = 'auto' | 'labels' | 'icons';

const ACTION_BAR_LAYOUTS = ['auto', 'wrap', 'scroll'] as const satisfies readonly ActionBarLayout[];
const CHIP_DENSITIES = ['auto', 'labels', 'icons'] as const satisfies readonly ChipDensity[];
const ACTION_BAR_DESCRIPTION_KEYS: Record<ActionBarLayout, TranslationKeyNoParams> = {
    auto: 'settingsSessionPages.composer.actionBarAutoDescription',
    wrap: 'settingsSessionPages.composer.actionBarWrapDescription',
    scroll: 'settingsSessionPages.composer.actionBarScrollDescription',
};
const CHIP_DENSITY_DESCRIPTION_KEYS: Record<ChipDensity, TranslationKeyNoParams> = {
    auto: 'settingsSessionPages.composer.chipsAutoDescription',
    labels: 'settingsSessionPages.composer.chipsLabelsDescription',
    icons: 'settingsSessionPages.composer.chipsIconsDescription',
};

export const SessionComposerSettingsView = React.memo(function SessionComposerSettingsView() {
    const { theme } = useUnistyles();
    const messageSendMode = useSetting('sessionMessageSendMode');
    const busySteerSendPolicy = useSetting('sessionBusySteerSendPolicy');
    const [nonSteerableSendPrompt, setNonSteerableSendPrompt] = useSettingMutable('sessionNonSteerableSendPrompt');
    const [pendingQueueDeliveryTiming, setPendingQueueDeliveryTiming] = useSettingMutable('sessionPendingQueueDeliveryTiming');
    const [pendingQueueDrainMode, setPendingQueueDrainMode] = useSettingMutable('sessionPendingQueueDrainMode');
    const [sessionInactiveResumePolicy, setSessionInactiveResumePolicy] = useSettingMutable('sessionInactiveResumePolicy');
    const agentInputEnterToSend = useSetting('agentInputEnterToSend');
    const agentInputEnterToSendNative = useSetting('agentInputEnterToSendNative');
    const { setSetting } = useSettingActionFeedback();
    const [agentInputHistoryScope, setAgentInputHistoryScope] = useSettingMutable('agentInputHistoryScope');
    const [agentInputActionBarLayout, setAgentInputActionBarLayout] = useSettingMutable('agentInputActionBarLayout');
    const [agentInputChipDensity, setAgentInputChipDensity] = useSettingMutable('agentInputChipDensity');
    const [newSessionPresentationMode, setNewSessionPresentationMode] = useSettingMutable('newSessionPresentationModeV1');
    const [newSessionDraftEntryMode, setNewSessionDraftEntryMode] = useSettingMutable('newSessionDraftEntryMode');
    const [newSessionAfterSend, setNewSessionAfterSend] = useSettingMutable('newSessionAfterSendV1');
    const [, setKeepFocusAfterSend] = useLocalSettingMutable('composerKeepFocusAfterSend');
    const keepFocusAfterSend = useComposerKeepsFocusAfterSend();
    const [typeToFocusEnabled, setTypeToFocusEnabled] = useLocalSettingMutable('composerTypeToFocusEnabled');
    const [composerSurfaceStyle, setComposerSurfaceStyle] = useSettingMutable('composerSurfaceStyle');
    const [rememberBannerVisibility, setRememberBannerVisibility] = useSettingMutable('sessionComposerRememberBannerVisibility');
    const collapsedBannerKinds = useComposerBannerCollapseRecord();
    const hiddenBannerCount = getExplicitlyCollapsedComposerBannerKinds(collapsedBannerKinds).length;
    const enterToSendEnabled = Platform.OS === 'web' ? agentInputEnterToSend : agentInputEnterToSendNative;
    const setEnterToSendEnabled = React.useCallback((value: boolean) => {
        void setSetting(SESSION_COMPOSER_SETTINGS.settings.enterToSend, value);
    }, [setSetting]);
    const enterToSendSubtitle = enterToSendEnabled
        ? Platform.OS === 'web'
            ? t('settingsFeatures.enterToSendEnabled')
            : t('settingsSession.inputBehavior.enterToSendEnabledNativeSubtitle')
        : t('settingsFeatures.enterToSendDisabled');

    const normalizedHistoryScope: AgentInputHistoryScope = agentInputHistoryScope === 'global' ? 'global' : 'perSession';
    const busySendBehavior = resolveSessionBusySendBehavior({ messageSendMode, busySteerSendPolicy });
    const setBusySendBehavior = React.useCallback((value: SessionBusySendBehavior) => {
        void setSetting(SESSION_COMPOSER_SETTINGS.settings.sendMode, value);
    }, [setSetting]);
    const inactiveResumePolicyOptions = SESSION_INACTIVE_RESUME_POLICY_VALUES.map((policy) => {
        switch (policy) {
            case 'when_available':
                return {
                    id: policy,
                    label: t('settingsSessionPages.composer.resumeWhenPossible'),
                    description: t('settingsSession.messageSending.inactiveResumePolicy.whenAvailableSubtitle'),
                };
            case 'online_only':
                return {
                    id: policy,
                    label: t('settingsSessionPages.composer.resumeIfOnline'),
                    description: t('settingsSession.messageSending.inactiveResumePolicy.onlineOnlySubtitle'),
                };
            case 'manual':
                return {
                    id: policy,
                    label: t('settingsSessionPages.composer.resumeNever'),
                    description: t('settingsSession.messageSending.inactiveResumePolicy.manualSubtitle'),
                };
        }
    });
    const settings = SESSION_COMPOSER_SETTINGS.settings;

    return (
        <ItemList style={{ paddingTop: 0 }}>
            <SettingsPageHeader description={t('settingsSessionPages.composer.pageDescription')} />
            <ItemGroup
                title={t('settingsSessionPages.composer.newSessionsSection')}
                description={t('settingsSessionPages.composer.newSessionsDescription')}
            >
                <SettingAnchor setting={settings.draftEntry}>
                    <SegmentedChoiceItem<'resumePrevious' | 'alwaysFresh'>
                        subtitleLines={0}
                        testID="settings-new-session-draft-entry"
                        testIDPrefix="settings-new-session-draft-entry"
                        title={t(settings.draftEntry.titleKey)}
                        options={[
                            { id: 'resumePrevious', label: t('settingsSessionPages.composer.draftResume'), description: t('settingsSession.newSessionDraftEntry.resumeSubtitle') },
                            { id: 'alwaysFresh', label: t('settingsSessionPages.composer.draftFresh'), description: t('settingsSession.newSessionDraftEntry.freshSubtitle') },
                        ]}
                        value={newSessionDraftEntryMode === 'alwaysFresh' ? 'alwaysFresh' : 'resumePrevious'}
                        onChange={setNewSessionDraftEntryMode}
                    />
                </SettingAnchor>
                <SettingAnchor setting={settings.afterSend}>
                    <SegmentedChoiceItem<NewSessionAfterSendMode | 'default'>
                        subtitleLines={0}
                        testID="settings-new-session-after-send"
                        testIDPrefix="settings-new-session-after-send"
                        title={t(settings.afterSend.titleKey)}
                        options={[
                            { id: 'default', label: t('common.default'), description: t('settingsSession.newSessionAfterSend.defaultSubtitle') },
                            { id: 'open', label: t('settingsSession.newSessionAfterSend.openTitle'), description: t('settingsSession.newSessionAfterSend.openSubtitle') },
                            { id: 'startAnother', label: t('settingsSession.newSessionAfterSend.startAnotherTitle'), description: t('settingsSession.newSessionAfterSend.startAnotherSubtitle') },
                        ]}
                        value={newSessionAfterSend ?? 'default'}
                        onChange={(next) => setNewSessionAfterSend(next === 'default' ? null : next)}
                    />
                </SettingAnchor>
                <SettingAnchor setting={settings.presentation}>
                    <SegmentedChoiceItem<NewSessionPresentationModeV1>
                        subtitleLines={0}
                        testID="settings-new-session-presentation"
                        testIDPrefix="settings-new-session-presentation"
                        title={t(settings.presentation.titleKey)}
                        options={[
                            { id: 'auto', label: t('settingsSession.sessionCreation.presentationAutoTitle'), description: t('settingsSession.sessionCreation.presentationAutoSubtitle') },
                            { id: 'screen', label: t('settingsSession.sessionCreation.presentationScreenTitle'), description: t('settingsSession.sessionCreation.presentationScreenSubtitle') },
                            { id: 'modal', label: t('settingsSession.sessionCreation.presentationModalTitle'), description: t('settingsSession.sessionCreation.presentationModalSubtitle') },
                            { id: 'docked', label: t('settingsSession.sessionCreation.presentationDockedTitle'), description: t('settingsSession.sessionCreation.presentationDockedSubtitle') },
                        ]}
                        value={newSessionPresentationMode}
                        onChange={setNewSessionPresentationMode}
                    />
                </SettingAnchor>
            </ItemGroup>

            <ItemGroup
                title={t('settingsSessionPages.composer.typingSection')}
                description={t('settingsSessionPages.composer.typingDescription')}
            >
                <SettingRow
                    setting={settings.enterToSend}
                    testID="settings-composer-enter-to-send"
                    subtitle={enterToSendSubtitle}
                    rightElement={<Switch value={enterToSendEnabled} onValueChange={setEnterToSendEnabled} />}
                    showChevron={false}
                    onPress={() => setEnterToSendEnabled(!enterToSendEnabled)}
                />
                <SettingRow
                    setting={settings.keepFocus}
                    testID="settings-keep-composer-focus-after-send"
                    subtitle={t('settingsSession.inputBehavior.keepFocusSubtitle')}
                    rightElement={<Switch value={keepFocusAfterSend} onValueChange={setKeepFocusAfterSend} />}
                    showChevron={false}
                    onPress={() => setKeepFocusAfterSend(!keepFocusAfterSend)}
                />
                {settingRendersOnHost(settings.typeToFocus) ? (
                    <SettingRow
                        setting={settings.typeToFocus}
                        testID="settings-composer-type-to-focus"
                        subtitle={t('settingsSession.inputBehavior.typeToFocusSubtitle')}
                        rightElement={<Switch value={typeToFocusEnabled} onValueChange={setTypeToFocusEnabled} />}
                        showChevron={false}
                        onPress={() => setTypeToFocusEnabled(!typeToFocusEnabled)}
                    />
                ) : null}
                {settingRendersOnHost(settings.historyScope) ? (
                    <SettingAnchor setting={settings.historyScope}>
                        <SegmentedChoiceItem<AgentInputHistoryScope>
                            subtitleLines={0}
                            testID="settings-composer-history-scope"
                            testIDPrefix="settings-composer-history-scope"
                            title={t(settings.historyScope.titleKey)}
                            options={[
                                { id: 'perSession', label: t('settingsFeatures.historyScopePerSessionOption'), description: t('settingsFeatures.historyScopePerSession') },
                                { id: 'global', label: t('settingsFeatures.historyScopeGlobalOption'), description: t('settingsFeatures.historyScopeGlobal') },
                            ]}
                            value={normalizedHistoryScope}
                            onChange={setAgentInputHistoryScope}
                        />
                    </SettingAnchor>
                ) : null}
            </ItemGroup>

            <ItemGroup title={t('settingsSession.messageSending.title')} description={t('settingsSession.messageSending.footer')}>
                <SettingAnchor setting={settings.sendMode}>
                    <SegmentedChoiceItem<SessionBusySendBehavior>
                        subtitleLines={0}
                        testID="settings-composer-send-mode"
                        testIDPrefix="settings-composer-send-mode"
                        title={t(settings.sendMode.titleKey)}
                        options={[
                            { id: 'add_to_turn', label: t('settingsSessionPages.composer.addToTurn'), description: t('settingsSession.messageSending.busySend.addToTurnSubtitle') },
                            { id: 'wait_for_turn', label: t('settingsSessionPages.composer.waitForTurn'), description: t('settingsSession.messageSending.busySend.waitForTurnSubtitle') },
                            { id: 'interrupt', label: t('settingsSessionPages.composer.stopAndSend'), description: t('settingsSession.messageSending.busySend.interruptSubtitle') },
                        ]}
                        value={busySendBehavior}
                        onChange={setBusySendBehavior}
                    />
                </SettingAnchor>
                <SettingAnchor setting={settings.nonSteerablePrompt}>
                    <SegmentedChoiceItem<NonSteerableSendPrompt>
                        subtitleLines={0}
                        testID="settings-composer-non-steerable-prompt"
                        testIDPrefix="settings-composer-non-steerable-prompt"
                        title={t(settings.nonSteerablePrompt.titleKey)}
                        options={[
                            { id: 'on', label: t('settingsSession.messageSending.nonSteerablePrompt.onTitle'), description: t('settingsSession.messageSending.nonSteerablePrompt.onSubtitle') },
                            { id: 'queue_silently', label: t('settingsSession.messageSending.nonSteerablePrompt.queueTitle'), description: t('settingsSession.messageSending.nonSteerablePrompt.queueSubtitle') },
                            { id: 'off', label: t('settingsSession.messageSending.nonSteerablePrompt.offTitle'), description: t('settingsSession.messageSending.nonSteerablePrompt.offSubtitle') },
                        ]}
                        value={nonSteerableSendPrompt}
                        onChange={setNonSteerableSendPrompt}
                    />
                </SettingAnchor>
            </ItemGroup>

            <ItemGroup
                title={t('settingsSessionPages.composer.inactiveSessionsSection')}
                description={t('settingsSessionPages.composer.inactiveSessionsDescription')}
            >
                <SettingAnchor setting={settings.inactiveResume}>
                    <SegmentedChoiceItem<SessionInactiveResumePolicy>
                        subtitleLines={0}
                        testID="settings-composer-inactive-resume"
                        testIDPrefix="settings-composer-inactive-resume"
                        title={t(settings.inactiveResume.titleKey)}
                        options={inactiveResumePolicyOptions}
                        value={sessionInactiveResumePolicy}
                        onChange={setSessionInactiveResumePolicy}
                    />
                </SettingAnchor>
            </ItemGroup>

            <ItemGroup
                title={t('settingsSessionPages.composer.pendingSection')}
                description={t('settingsSessionPages.composer.pendingDescription')}
            >
                <SettingAnchor setting={settings.pendingTiming}>
                    <SegmentedChoiceItem<PendingQueueDeliveryTiming>
                        subtitleLines={0}
                        testID="settings-composer-pending-timing"
                        testIDPrefix="settings-composer-pending-timing"
                        title={t(settings.pendingTiming.titleKey)}
                        options={[
                            { id: 'after_foreground_ready', label: t('settingsSessionPages.composer.timingAfterReply'), description: t('settingsSession.messageSending.pendingDeliveryTiming.afterForegroundReadySubtitle') },
                            { id: 'after_runtime_idle', label: t('settingsSessionPages.composer.timingWhenIdle'), description: t('settingsSession.messageSending.pendingDeliveryTiming.afterRuntimeIdleSubtitle') },
                        ]}
                        value={pendingQueueDeliveryTiming === 'after_runtime_idle' ? 'after_runtime_idle' : 'after_foreground_ready'}
                        onChange={setPendingQueueDeliveryTiming}
                    />
                </SettingAnchor>
                <SettingAnchor setting={settings.pendingDrain}>
                    <SegmentedChoiceItem<SessionPendingQueueDrainMode>
                        subtitleLines={0}
                        testID="settings-composer-pending-drain"
                        testIDPrefix="settings-composer-pending-drain"
                        title={t(settings.pendingDrain.titleKey)}
                        options={[
                            { id: 'one_at_a_time', label: t('settingsSession.messageSending.pendingDrainMode.oneAtATimeTitle'), description: t('settingsSession.messageSending.pendingDrainMode.oneAtATimeSubtitle') },
                            { id: 'drain_all', label: t('settingsSession.messageSending.pendingDrainMode.drainAllTitle'), description: t('settingsSession.messageSending.pendingDrainMode.drainAllSubtitle') },
                        ]}
                        value={pendingQueueDrainMode}
                        onChange={setPendingQueueDrainMode}
                    />
                </SettingAnchor>
            </ItemGroup>

            <ItemGroup
                title={t('settingsSessionPages.composer.layoutSection')}
                description={t('settingsSession.input.footer')}
            >
                {/* One device-local placement for every composer: what stays in the row, goes in + or is hidden. */}
                <SettingRow
                    setting={settings.customize}
                    testID="settings-composer-customize"
                    icon={<Icon name="sliders-horizontal" size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
                    onPress={() => openComposerPlacementCustomizer()}
                />
                <SettingAnchor setting={settings.actionBar}>
                    <Item
                        testID="settings-composer-action-bar"
                        title={t(settings.actionBar.titleKey)}
                        subtitle={t(ACTION_BAR_DESCRIPTION_KEYS[agentInputActionBarLayout] ?? ACTION_BAR_DESCRIPTION_KEYS.auto)}
                        accessoryLayout="stacked"
                        showChevron={false}
                        rightElement={(
                            <SelectionTiles<ActionBarLayout>
                                variant="visual"
                                accessibilityLabel={t(settings.actionBar.titleKey)}
                                testIdPrefix="settings-composer-action-bar"
                                value={agentInputActionBarLayout}
                                onChange={(next) => { if (next) setAgentInputActionBarLayout(next); }}
                                options={ACTION_BAR_LAYOUTS.map((layout) => ({
                                    id: layout,
                                    title: t(`settingsAppearance.agentInputActionBarLayoutOptions.${layout}`),
                                    preview: <ComposerActionBarPreview layout={layout} />,
                                }))}
                            />
                        )}
                    />
                </SettingAnchor>
                <SettingAnchor setting={settings.chipDensity}>
                    <Item
                        testID="settings-composer-chip-density"
                        title={t(settings.chipDensity.titleKey)}
                        subtitle={t(CHIP_DENSITY_DESCRIPTION_KEYS[agentInputChipDensity] ?? CHIP_DENSITY_DESCRIPTION_KEYS.auto)}
                        accessoryLayout="stacked"
                        showChevron={false}
                        rightElement={(
                            <SelectionTiles<ChipDensity>
                                variant="visual"
                                accessibilityLabel={t(settings.chipDensity.titleKey)}
                                testIdPrefix="settings-composer-chip-density"
                                value={agentInputChipDensity}
                                onChange={(next) => { if (next) setAgentInputChipDensity(next); }}
                                options={CHIP_DENSITIES.map((density) => ({
                                    id: density,
                                    title: t(`settingsAppearance.agentInputChipDensityOptions.${density}`),
                                    preview: <ComposerChipDensityPreview density={density} />,
                                }))}
                            />
                        )}
                    />
                </SettingAnchor>
                <SettingRow
                    setting={settings.glass}
                    rightElement={
                        <Switch
                            testID="settings-composer-glassSurface-switch"
                            value={composerSurfaceStyle === 'glass'}
                            onValueChange={(next) => setComposerSurfaceStyle(next ? 'glass' : 'standard')}
                        />
                    }
                    showChevron={false}
                    onPress={() => setComposerSurfaceStyle(composerSurfaceStyle === 'glass' ? 'standard' : 'glass')}
                />
            </ItemGroup>

            <ItemGroup title={t('settingsSession.banners.title')} description={t('settingsSession.banners.footer')}>
                <SettingRow
                    setting={settings.rememberBanners}
                    rightElement={
                        <Switch
                            testID="settings-composer-rememberBannerVisibility-switch"
                            value={rememberBannerVisibility}
                            onValueChange={setRememberBannerVisibility}
                        />
                    }
                    showChevron={false}
                    onPress={() => setRememberBannerVisibility(!rememberBannerVisibility)}
                />
                {hiddenBannerCount > 0 ? (
                    <Item
                        testID="settings-composer-resetHiddenBanners"
                        title={t('settingsSession.banners.resetHiddenTitle')}
                        subtitle={t('settingsSession.banners.resetHiddenSubtitle')}
                        detail={String(hiddenBannerCount)}
                        onPress={() => writeComposerBannerCollapse(clearExplicitlyCollapsedComposerBanners(readComposerBannerCollapse()))}
                        showChevron={false}
                    />
                ) : null}
            </ItemGroup>
        </ItemList>
    );
});

export default SessionComposerSettingsView;
