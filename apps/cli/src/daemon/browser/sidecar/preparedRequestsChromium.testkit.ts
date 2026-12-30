import type { SidecarBrowserBinaryCandidate } from './binary';

const executable = process.env.HAPPIER_TEST_CHROMIUM_EXECUTABLE;
export const managedBrowserRuntimeHome = process.env.HAPPIER_TEST_BROWSER_RUNTIME_HOME;
export const hasPreparedRequestsChromium = Boolean(executable || managedBrowserRuntimeHome);

// Test runs with a supplied binary replace only filesystem discovery of the managed install.
export const resolvePreparedRequestsChromium = executable ? async (): Promise<SidecarBrowserBinaryCandidate> => ({
    source: 'managedBrowserPackage',
    discoveryKind: 'managedRuntime',
    available: true,
    executablePath: executable,
    provenance: { origin: 'managed_package', pinnedVersion: '1.0.0.0', channel: 'stable',
        integrityDigest: `sha256:${'a'.repeat(64)}`, license: 'BSD-3-Clause' },
}) : undefined;
