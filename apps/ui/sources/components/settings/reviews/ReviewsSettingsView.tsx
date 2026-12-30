import * as React from 'react';

import { Switch } from '@/components/ui/forms/Switch';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { LlmTaskRunnerPicker } from '@/components/settings/llmTasks/LlmTaskRunnerPicker';
import { MachineAdministrationTargetSelector } from '@/components/settings/machines/MachineAdministrationTargetSelector';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { SettingAnchor, SettingRow, SettingSection } from '@/components/settings/shell/SettingRow';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import { useMachineAdministrationTargetSelection } from '@/sync/domains/machines/administration/useTargetSelection';
import { useSetting, useSettingMutable } from '@/sync/domains/state/storage';
import { getLanguageEnglishName, getLanguageNativeName, SUPPORTED_LANGUAGE_CODES, t } from '@/text';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';

import { REVIEWS_SETTINGS } from './reviewsSettings';
import { WalkthroughSavedSettings } from './WalkthroughSavedSettings';

/** How changes are explained to the person (walkthroughs) and how a Review's quality score is read. */
export const ReviewsSettingsView = React.memo(function ReviewsSettingsView() {
    // Walkthroughs need source control; the quality score does not.
    const walkthroughsEnabled = useFeatureEnabled(REVIEWS_SETTINGS.settings.explainChanges.featureId!);
    // The same Machine as Files & source control, where these settings stood before.
    const administrationTargetSelection = useMachineAdministrationTargetSelection(
        MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.sourceControl,
    );
    const executionTarget = administrationTargetSelection.resolveExecutionTarget();
    const selectionState = administrationTargetSelection.state;
    const selectedMachineName = selectionState.kind === 'unselected'
        ? null
        : selectionState.kind === 'online'
            ? selectionState.machine.displayName
            : selectionState.snapshot?.displayName ?? selectionState.target.machineId;
    const { setSetting } = useSettingActionFeedback();
    const reviewQualityAggregation = useSetting('reviewQualityAggregation');
    const [explainChanges, setExplainChanges] = useSettingMutable('scm.diffSummary.enabled');
    // The other Walkthrough controls only act while Explain changes is on.
    const explainOff = explainChanges === false;
    const [prepareAfterTurn] = useSettingMutable('scm.diffSummary.prefetch');
    const [investigateSurroundingFiles] = useSettingMutable('scm.diffSummary.investigateSurroundingFiles');
    const [outputLanguage] = useSettingMutable('scm.diffSummary.outputLanguage');
    const [outputLanguageMenuOpen, setOutputLanguageMenuOpen] = React.useState(false);
    const selectedOutputLanguage = typeof outputLanguage === 'string' ? outputLanguage : '';
    // Empty follows the app language; a stored tag outside the app's languages stays listed as the current choice.
    const outputLanguageItems = React.useMemo(() => [
        { id: '', title: t('walkthroughSettings.appLanguage') },
        ...SUPPORTED_LANGUAGE_CODES.map((code) => {
            const nativeName = getLanguageNativeName(code);
            const englishName = getLanguageEnglishName(code);
            return { id: code, title: nativeName, subtitle: englishName !== nativeName ? englishName : undefined };
        }),
        ...(selectedOutputLanguage && !SUPPORTED_LANGUAGE_CODES.some((code) => code === selectedOutputLanguage)
            ? [{ id: selectedOutputLanguage, title: selectedOutputLanguage }] : []),
    ], [selectedOutputLanguage]);
    const [summaryRunnerChoice] = useSettingMutable('scm.diffSummary.runnerV1');
    const [summaryModelAvailable, setSummaryModelAvailable] = React.useState(false);
    // Keep the node stable so phone chrome does not withdraw and republish it when a setting settles.
    const headerActions = React.useMemo(() => walkthroughsEnabled ? (
        <MachineAdministrationTargetSelector
            selection={administrationTargetSelection}
            testIDPrefix="settings.reviews.administration.target"
            presentation="chip"
        />
    ) : undefined, [administrationTargetSelection, walkthroughsEnabled]);

    return (
        <ItemList style={{ paddingTop: 0 }}>
            <SettingsPageHeader description={t('settings.reviewsSubtitle')} actions={headerActions} />

            {walkthroughsEnabled ? (
                <SettingSection section={REVIEWS_SETTINGS.sectionRefs.walkthroughs}>
                    <ItemGroup title={t('walkthroughSettings.title')} description={t('walkthroughSettings.description')}>
                        <SettingRow setting={REVIEWS_SETTINGS.settings.explainChanges} subtitleLines={0} showChevron={false}
                            rightElement={<Switch value={explainChanges !== false} onValueChange={setExplainChanges} />}
                            onPress={() => setExplainChanges(explainChanges === false)} />
                        <SettingAnchor setting={REVIEWS_SETTINGS.settings.summaryModel}>
                            <LlmTaskRunnerPicker
                                task="scm_diff_summary"
                                disabled={explainOff}
                                value={summaryRunnerChoice}
                                onChange={next => { void setSetting(REVIEWS_SETTINGS.settings.summaryModel, projectNativeJsonValueForTransport(next)); }}
                                onAvailabilityChange={setSummaryModelAvailable}
                                machineId={executionTarget?.machine.id ?? null}
                                serverId={executionTarget?.serverId ?? null}
                                engineFieldTitle={t(REVIEWS_SETTINGS.settings.summaryModel.titleKey)}
                                testIDPrefix="settings.reviews.summaryModel"
                            />
                        </SettingAnchor>
                        <SettingAnchor setting={REVIEWS_SETTINGS.settings.outputLanguage}>
                            <DropdownMenu
                                open={outputLanguageMenuOpen}
                                onOpenChange={setOutputLanguageMenuOpen}
                                items={outputLanguageItems}
                                selectedId={selectedOutputLanguage}
                                variant="selectable"
                                matchTriggerWidth
                                connectToTrigger
                                onSelect={(id) => {
                                    void setSetting(REVIEWS_SETTINGS.settings.outputLanguage, id);
                                    setOutputLanguageMenuOpen(false);
                                }}
                                itemTrigger={{
                                    title: t(REVIEWS_SETTINGS.settings.outputLanguage.titleKey),
                                    subtitle: t('walkthroughSettings.outputLanguageDescription'),
                                    showSelectedSubtitle: false,
                                    detailFormatter: (item) => item?.title ?? t('walkthroughSettings.appLanguage'),
                                    itemProps: { testID: 'settings.reviews.outputLanguage', subtitleLines: 0, disabled: explainOff },
                                }}
                            />
                        </SettingAnchor>
                        <SettingRow setting={REVIEWS_SETTINGS.settings.investigateSurroundingFiles} subtitleLines={0} showChevron={false}
                            rightElement={<Switch value={investigateSurroundingFiles === true} disabled={explainOff}
                                onValueChange={value => { void setSetting(REVIEWS_SETTINGS.settings.investigateSurroundingFiles, value); }} />}
                            onPress={explainOff ? undefined : () => { void setSetting(REVIEWS_SETTINGS.settings.investigateSurroundingFiles, investigateSurroundingFiles !== true); }} />
                        <WalkthroughSavedSettings machineId={executionTarget?.machine.id ?? null} serverId={executionTarget?.serverId ?? null}
                            machineAvailability={administrationTargetSelection.state.kind}
                            machineName={administrationTargetSelection.candidates.find(candidate => candidate.target.machineId === executionTarget?.machine.id)?.displayName ?? selectedMachineName ?? ''}
                            prepareAfterTurn={prepareAfterTurn === true} explainEnabled={!explainOff}
                            onPrepareAfterTurn={value => { void setSetting(REVIEWS_SETTINGS.settings.prepareAfterTurn, value); }} modelAvailable={summaryModelAvailable} />
                    </ItemGroup>
                </SettingSection>
            ) : null}

            <SettingSection section={REVIEWS_SETTINGS.sectionRefs.quality}>
                <ItemGroup>
                    <SettingAnchor setting={REVIEWS_SETTINGS.settings.reviewQualityAggregation}>
                        <SegmentedChoiceItem
                            title={t('walkthroughSettings.qualityScoreTitle')}
                            subtitle={t('walkthroughSettings.qualityScoreDescription')}
                            subtitleLines={0}
                            testIDPrefix="settings.reviews.reviewQualityAggregation"
                            options={[
                                { id: 'lowest', label: t('walkthroughSettings.qualityScoreLowest') },
                                { id: 'median', label: t('walkthroughSettings.qualityScoreMedian') },
                            ]}
                            value={reviewQualityAggregation}
                            onChange={value => { void setSetting(REVIEWS_SETTINGS.settings.reviewQualityAggregation, value); }}
                        />
                    </SettingAnchor>
                </ItemGroup>
            </SettingSection>
        </ItemList>
    );
});
