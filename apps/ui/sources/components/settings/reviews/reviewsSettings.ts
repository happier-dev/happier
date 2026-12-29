import { defineSettingsPage } from '@/components/settings/catalog/settingDeclarations';
import { scmDiffSummarySettingBinding, SCM_DIFF_SUMMARY_SETTING_KEYS } from '@/settings/scmDiffSummary/settings';

/**
 * The searchable settings of the `reviews` page. They stood on Files & source control before and keep the
 * anchors they had there, so saved links, Actions and approvals still name the same setting.
 */
export const REVIEWS_SETTINGS = defineSettingsPage({
    pageId: 'reviews',
    sections: {
        walkthroughs: {
            titleKey: 'walkthroughSettings.title',
            settings: {
                explainChanges: { anchor: 'sourceControl.explainChanges' },
                summaryModel: { anchor: 'sourceControl.summaryModel', storage: scmDiffSummarySettingBinding(SCM_DIFF_SUMMARY_SETTING_KEYS.runner) },
                outputLanguage: { anchor: 'sourceControl.outputLanguage', storage: scmDiffSummarySettingBinding(SCM_DIFF_SUMMARY_SETTING_KEYS.outputLanguage) },
                investigateSurroundingFiles: { anchor: 'sourceControl.investigateSurroundingFiles',
                    storage: scmDiffSummarySettingBinding(SCM_DIFF_SUMMARY_SETTING_KEYS.investigateSurroundingFiles) },
                prepareAfterTurn: { anchor: 'sourceControl.prepareAfterTurn', storage: scmDiffSummarySettingBinding(SCM_DIFF_SUMMARY_SETTING_KEYS.prefetch) },
                savedWalkthroughs: { anchor: 'sourceControl.savedWalkthroughs' },
            },
        },
        quality: {
            settings: {
                reviewQualityAggregation: { anchor: 'sourceControl.reviewQualityAggregation' },
            },
        },
    },
});
