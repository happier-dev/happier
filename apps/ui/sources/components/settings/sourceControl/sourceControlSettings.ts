import { scmGitRoutingStorage, scmBackendDefaultDiffStorage } from '@happier-dev/protocol/actions/settings/accountSettingBindings';
import { defineSettingsPage, settingsHosts } from '@/components/settings/catalog/settingDeclarations';

import { remoteConfirmationStorage } from '@happier-dev/protocol/actions/settings/accountSettingBindings';

/** The searchable settings of the `sourceControl` page. Rows render their labels from these declarations. */
export const SOURCE_CONTROL_SETTINGS = defineSettingsPage({
    pageId: 'sourceControl',
    sections: {
        aiSuggestions: {
            titleKey: 'files.editing.aiSuggestions.title',
            settings: {
                aiSuggestionsEnabled: {}, aiSuggestionsProvider: {}, aiSuggestionsModel: {}, aiSuggestionsNextEdit: {}, aiSuggestionsNextEditModel: {},
                aiSuggestionsMode: {}, aiSuggestionsDelay: {}, aiSuggestionsExcluded: {},
                aiSuggestionsDisabledLanguages: {}, aiSuggestionsUsage: {},
            },
        },
        commits: {
            titleKey: 'settingsSourceControl.page.commits.title',
            settings: {
                gitIdentity: {},
                commitStrategy: {},
                commitMessageGenerator: {},
                commitMessageInstructions: {},
                includeCoAuthoredBy: {},
            },
        },
        remote: {
            titleKey: 'settingsSourceControl.page.remote.title',
            settings: {
                confirmBeforePulling: { storage: remoteConfirmationStorage('pull'),  },
                confirmBeforePushing: { storage: remoteConfirmationStorage('push'),  },
                pushRejection: {},
                pullRequestPlacement: {},
                resourceOpenLocation: {},
            },
        },
        routing: {
            titleKey: 'settingsSourceControl.page.routing.title',
            settings: {
                gitRouting: { storage: scmGitRoutingStorage },
            },
        },
        files: {
            titleKey: 'settingsSourceControl.page.files.title',
            settings: {
                trackAgentEdits: { anchor: 'files.trackAgentEdits' },
                askWithoutSessionTarget: { anchor: 'files.askWithoutSessionTarget' },
                imageBackground: { anchor: 'files.imageBackground' },
                // The renderer and layout rows exist on web only (the view's `Platform.OS === 'web'`).
                diffRenderer: { host: settingsHosts.web },
                diffLayout: {

                    host: settingsHosts.web,

                },
                syntaxHighlighting: {},
                changedFilesDensity: {},
                gitPaneLayout: {},
                changedFilesLayout: {},
                showLineNumbersInDiffs: {},
                showLineNumbersInToolViews: {},
                wrapLinesInDiffs: {},
            },
        },
        backends: {
            // One row per source-control backend the chosen machine offers (page state).
            settings: {
                backendDefaultDiff: { storage: scmBackendDefaultDiffStorage },
            },
        },
        editor: {
            titleKey: 'settingsSourceControl.editor',
            settings: {
                editorAutoSave: {},
                editorFormatOnSave: {},
                editorInlayHints: {},
                editorSemanticHighlighting: {},
            },
        },
        // The same Editor section on the page; this row renders only with the rich Markdown editor.
        editorMarkdown: {
            titleKey: 'settingsSourceControl.editor',
            featureId: 'files.markdownRichEditor',
            settings: {
                markdownEditMode: {},
            },
        },
    },
});
