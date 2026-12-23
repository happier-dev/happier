import { compareSemVer } from '@happier-dev/protocol/updates/semverComparison';

import type { InstallableDepDataLike } from './installablesRegistry';

export function isInstallableDepUpdateAvailable(data: InstallableDepDataLike | null): boolean {
    if (!data?.installed) return false;
    const installed = data.installedVersion;
    const latest = data.latestVersionCheck && data.latestVersionCheck.ok ? data.latestVersionCheck.latestVersion : null;
    if (!installed || !latest) return false;
    return compareSemVer(installed, latest) === -1;
}
