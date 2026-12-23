import type { ScmBackendSettingsPlugin } from '@/scm/settings/scmBackendSettingsPlugin';

export const gitScmBackendSettingsPlugin: ScmBackendSettingsPlugin = {
    backendId: 'git',
    title: 'Git',
    descriptionKey: 'settingsSourceControl.backends.git.description',
    infoItems: [
        {
            id: 'commitModel',
            titleKey: 'settingsSourceControl.backends.changeSetTitle',
            subtitleKey: 'settingsSourceControl.backends.git.changeSetSubtitle',
            iconName: 'stack-simple',
        },
        {
            id: 'partialSelection',
            titleKey: 'settingsSourceControl.backends.partialSelectionTitle',
            subtitleKey: 'settingsSourceControl.backends.git.partialSelectionSubtitle',
            iconName: 'scissors',
        },
    ],
};
