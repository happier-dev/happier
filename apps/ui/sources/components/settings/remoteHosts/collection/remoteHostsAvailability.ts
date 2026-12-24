import { getDefaultSystemTaskRunner } from '@/components/systemTasks';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { t } from '@/text';
import { isDesktopHost } from '@/utils/platform/desktopHost';

/** Whether this device can manage remote hosts at all. */
export type RemoteHostsAvailability = 'available' | 'desktopOnly' | 'managementDisabled';

export function useRemoteHostsAvailability(): RemoteHostsAvailability {
    const managementEnabled = useFeatureEnabled('remoteHosts.management');
    if (!isDesktopHost() && getDefaultSystemTaskRunner().mode !== 'native') return 'desktopOnly';
    return managementEnabled ? 'available' : 'managementDisabled';
}

/** The one sentence that says why, for the page and for every row that leads to it. */
export function remoteHostsUnavailableTitle(availability: Exclude<RemoteHostsAvailability, 'available'>): string {
    return t(availability === 'desktopOnly' ? 'settings.remoteHostsDesktopOnlyTitle' : 'settings.remoteHostsManagementDisabledTitle');
}
