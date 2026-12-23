import { describe, expect, it } from 'vitest';

import type { InstallableDepDataLike } from './installablesRegistry';
import { isInstallableDepUpdateAvailable } from './installablesUpdateAvailable';

function installedDependency(installedVersion: string, latestVersion: string): InstallableDepDataLike {
    return {
        installed: true,
        installedVersion,
        sourceKind: 'path',
        lastInstallLogPath: null,
        lastBackgroundUpdateCheckAtMs: null,
        latestVersionCheck: { ok: true, latestVersion, label: null },
    };
}

describe('installable dependency update availability', () => {
    it.each([
        ['1.2.3-rc.1', '1.2.3', true],
        ['1.2.3', '1.2.4-rc.1', true],
        ['1.2.3', '1.2.3-rc.1', false],
        ['1.10.0', '1.9.0', false],
        ['v1.2.3', '1.2.4', true],
        ['unknown', '1.2.4', false],
    ])('compares installed %s to latest %s', (installed, latest, available) => {
        expect(isInstallableDepUpdateAvailable(installedDependency(installed, latest))).toBe(available);
    });
});
