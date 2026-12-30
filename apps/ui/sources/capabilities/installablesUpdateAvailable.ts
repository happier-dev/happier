import { compareSemVer } from '@happier-dev/protocol/updates/semverComparison';

import type { InstallableDepDataLike } from './installablesRegistry';

export function canReinstallInstallableDep(data: InstallableDepDataLike | null): data is InstallableDepDataLike & { installed: true; resolvedSource?: 'managed' | null } {
    return data?.installed === true && data.resolvedSource !== 'system' && data.sourceKind !== 'first_party_runtime';
}

export function isInstallableDepUpdateAvailable(data: InstallableDepDataLike | null): boolean {
    if (!canReinstallInstallableDep(data)) return false;
    const installed = data.installedVersion;
    const latest = data.latestVersionCheck && data.latestVersionCheck.ok ? data.latestVersionCheck.latestVersion : null;
    if (!installed || !latest) return false;
    return compareSemVer(installed, latest) === -1;
}
