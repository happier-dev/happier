import { compareVersions, normalizeSemverBase } from '@happier-dev/cli-common/update';

/** Official stable ACP builds report a three-component release version in initialize.agentInfo. */
export function isKimiAcpReleaseAtLeast(version: string | undefined, minimum: string): boolean {
    return version !== undefined && normalizeSemverBase(version) === version && compareVersions(version, minimum) >= 0;
}
