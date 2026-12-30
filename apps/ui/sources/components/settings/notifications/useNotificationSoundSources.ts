import { resolveInstalledPluginText } from '@/sync/domains/plugins/ui/installedPluginText';
import * as React from 'react';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import type { AppShellPluginUiProjectionValue } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import {
  notificationSoundLibrary,
  type NotificationSoundInfo,
} from '@/activity/notifications/sounds/notificationSoundLibrary';
import type {
  NotificationPluginSound,
  NotificationSoundSources,
} from './notificationSoundChoices';

const NO_PERSONAL_SOUNDS: readonly NotificationSoundInfo[] = Object.freeze([]);

const selectSoundsById = (value: AppShellPluginUiProjectionValue) =>
  value.pluginUiProjection?.soundsById;
const selectInstalledPackagesById = (value: AppShellPluginUiProjectionValue) =>
  value.pluginUiProjection?.installedPackagesById;

/**
 * The sounds the pickers offer beyond Happier's own: the committed plugin contributions and the ones
 * people added on this device. `reloadPersonal` re-reads the device store after an add.
 */
export function useNotificationSoundSources(accountScope: ServerAccountScope | null): NotificationSoundSources &
  Readonly<{ reloadPersonal: () => Promise<void> }> {
  const soundsById = useAppShellPluginUiProjection(selectSoundsById);
  const packagesById = useAppShellPluginUiProjection(
    selectInstalledPackagesById,
  );
  const plugins = React.useMemo<readonly NotificationPluginSound[]>(
    () =>
      Object.values(soundsById ?? {}).map((entry) => ({
        id: entry.id,
        label: entry.definition.label,
        pluginId: entry.pluginId,
        pluginName:
          resolveInstalledPluginText(entry.pluginId, 'displayName', packagesById?.[entry.pluginId]?.displayName) ?? entry.pluginId,
      })),
    [packagesById, soundsById],
  );

  const [personal, setPersonal] =
    React.useState<readonly NotificationSoundInfo[]>(NO_PERSONAL_SOUNDS);
  const { serverId, accountId } = accountScope ?? {};
  const reloadPersonal = React.useCallback(async () => {
    if (!serverId || !accountId) return;
    const next = await notificationSoundLibrary.list({ serverId, accountId }).catch(() => NO_PERSONAL_SOUNDS);
    setPersonal(next.length === 0 ? NO_PERSONAL_SOUNDS : next);
  }, [serverId, accountId]);
  React.useEffect(() => {
    void reloadPersonal();
  }, [reloadPersonal]);

  return { plugins, personal, reloadPersonal };
}
