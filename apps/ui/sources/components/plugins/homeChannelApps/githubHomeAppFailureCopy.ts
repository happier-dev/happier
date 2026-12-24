import { t } from '@/text';

/** Why this Home's GitHub app isn't connected, in the words both the trigger and the return page use. */
export function resolveGithubHomeAppFailureCopy(code: string): string {
    switch (code) {
        case 'access_denied': return t('settingsPlugins.eventAutomationComposer.githubHomeApp.failure.cancelled');
        case 'github_administrator_mismatch': return t('settingsPlugins.eventAutomationComposer.githubHomeApp.failure.administrator');
        case 'github_app_not_installed': return t('settingsPlugins.eventAutomationComposer.githubHomeApp.failure.notInstalled');
        case 'installation_conflict': return t('settingsPlugins.eventAutomationComposer.githubHomeApp.failure.conflict');
        case 'always_on_required': return t('settingsPlugins.eventAutomationComposer.githubHomeApp.failure.alwaysOn');
        case 'other_computer': return t('settingsPlugins.eventAutomationComposer.githubHomeApp.failure.otherComputer');
        default: return t('settingsPlugins.eventAutomationComposer.githubHomeApp.failure.other');
    }
}
