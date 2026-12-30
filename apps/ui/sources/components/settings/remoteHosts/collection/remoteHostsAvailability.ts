import { getDefaultSystemTaskRunner } from '@/components/systemTasks';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { t } from '@/text';
import { resolveSettingsHost, settingsHosts } from '@/components/settings/catalog/settingDeclarations';

/** Whether this device can manage remote hosts at all. */
export type RemoteHostsAvailability = 'available' | 'desktopOnly' | 'managementDisabled';

export function useRemoteHostsAvailability(): RemoteHostsAvailability {
    const managementEnabled = useFeatureEnabled('remoteHosts.management');
    const host = resolveSettingsHost();
    const availableOnHost = host.desktop ? settingsHosts.tauriDesktop(host) : getDefaultSystemTaskRunner().mode === 'native';
    if (!availableOnHost) return 'desktopOnly';
    return managementEnabled ? 'available' : 'managementDisabled';
}

/** The one sentence that says why, for the page and for every row that leads to it. */
export function remoteHostsUnavailableTitle(availability: Exclude<RemoteHostsAvailability, 'available'>): string {
    return t(availability === 'desktopOnly' ? 'settings.remoteHostsDesktopOnlyTitle' : 'settings.remoteHostsManagementDisabledTitle');
}
