import { CHROMIUM_FOR_TESTING_PRODUCT_SOURCE, resolveChromiumForTestingPlatform } from '@happier-dev/protocol/browser/sidecar/chromiumForTesting';
import type { ChromiumForTestingPlatformAsset } from '@happier-dev/protocol';

import { resolveInstalledChromiumForTesting } from '@/packagedRuntime/installables/sourceAdapters/chromiumForTesting';
import type { SidecarBrowserBinaryCandidate } from './binary';

/** Supplies sidecar provenance from the integrity-checked managed installation. */
export async function resolveManagedBrowserSidecarCandidate(params: Readonly<{
    platform?: string;
    arch?: string;
    assetOverride?: ChromiumForTestingPlatformAsset;
}> = {}): Promise<SidecarBrowserBinaryCandidate | null> {
    const platform = params.platform ?? process.platform;
    const arch = params.arch ?? process.arch;
    if (!resolveChromiumForTestingPlatform(platform, arch)) return null;

    const installed = await resolveInstalledChromiumForTesting({ platform, arch, asset: params.assetOverride });
    if (!installed) {
        return {
            source: 'managedBrowserPackage',
            discoveryKind: 'managedRuntime',
            available: false,
            disabledReason: 'Managed Chrome-for-Testing is not installed.',
        };
    }

    return {
        source: 'managedBrowserPackage',
        discoveryKind: 'managedRuntime',
        available: true,
        executablePath: installed.executablePath,
        provenance: {
            origin: 'managed_package',
            pinnedVersion: installed.pinnedVersion,
            channel: CHROMIUM_FOR_TESTING_PRODUCT_SOURCE.channel,
            integrityDigest: installed.integrityDigest,
            license: CHROMIUM_FOR_TESTING_PRODUCT_SOURCE.license,
        },
    };
}
