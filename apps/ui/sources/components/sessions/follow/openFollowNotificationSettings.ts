import { openAccountSettingsRoute } from '@/components/settings/shell/openAccountSettingsRoute';

/** Notifications edits the displayed Home Account; establish that Home before opening it. */
export async function openFollowNotificationSettings(params: Readonly<{
    serverId: string;
    navigate: () => void;
}>): Promise<void> {
    await openAccountSettingsRoute(params.serverId, params.navigate);
}
