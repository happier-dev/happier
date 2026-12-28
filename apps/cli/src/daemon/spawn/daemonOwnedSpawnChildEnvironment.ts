import { readPublishedDirectHomeOrigin } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { readActiveServerFromSettingsFile } from '@/configuration/serverSelection';

/**
 * The daemon's Home and server identity every process it launches for Sessions inherits (a runner,
 * or the session host): the launch strips ambient session-control keys, so these are handed over
 * explicitly from the daemon's configuration.
 */
export function buildDaemonOwnedSpawnChildEnv(): Record<string, string> {
    const directOrigin = readPublishedDirectHomeOrigin(configuration.activeServerId);
    const canonical = directOrigin
        ? readActiveServerFromSettingsFile(configuration.settingsFile)?.servers[configuration.activeServerId]?.serverUrl
        : undefined;
    return {
        HAPPIER_HOME_DIR: configuration.happyHomeDir,
        HAPPIER_ACTIVE_SERVER_ID: configuration.activeServerId,
        HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID:
            String(process.env.HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID ?? '').trim()
            || configuration.activeServerId,
        HAPPIER_SERVER_URL: canonical ?? configuration.serverUrl,
        // Process-local carrier listeners stay with their owner. Hand over a verified
        // direct route in the existing local slot, with the selected Home's authority.
        HAPPIER_LOCAL_SERVER_URL: directOrigin ?? configuration.apiServerUrl,
        HAPPIER_PUBLIC_SERVER_URL: canonical ?? configuration.publicServerUrl,
        HAPPIER_WEBAPP_URL: configuration.webappUrl,
    };
}
