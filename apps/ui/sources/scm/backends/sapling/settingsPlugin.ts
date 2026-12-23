import type { ScmBackendSettingsPlugin } from '@/scm/settings/scmBackendSettingsPlugin';

export const saplingScmBackendSettingsPlugin: ScmBackendSettingsPlugin = {
    backendId: 'sapling',
    title: 'Sapling',
    descriptionKey: 'settingsSourceControl.backends.sapling.description',
    infoItems: [
        {
            id: 'commitModel',
            titleKey: 'settingsSourceControl.backends.changeSetTitle',
            subtitleKey: 'settingsSourceControl.backends.sapling.changeSetSubtitle',
            iconName: 'git-branch',
        },
        {
            id: 'partialSelection',
            titleKey: 'settingsSourceControl.backends.partialSelectionTitle',
            subtitleKey: 'settingsSourceControl.backends.sapling.partialSelectionSubtitle',
            iconName: 'eye-slash',
        },
    ],
};
