import { describe, expect, it } from 'vitest';

import type { AppVariant } from '@/sync/runtime/appVariant';

import { buildHappierCliCommandName, buildHappierCliInstallCommand } from './happierCliInstallCommand';

describe('buildHappierCliInstallCommand', () => {
    it('uses the preview installer command for preview builds', () => {
        const appVariant: AppVariant = 'preview';
        expect(buildHappierCliInstallCommand({ appVariant })).toBe('curl -fsSL https://happier.dev/install | bash -s -- --channel preview');
    });

    it('uses the preview installer command for development builds', () => {
        const appVariant: AppVariant = 'development';
        expect(buildHappierCliInstallCommand({ appVariant })).toBe('curl -fsSL https://happier.dev/install | bash -s -- --channel preview');
    });

    it('uses the stable installer command for production builds', () => {
        const appVariant: AppVariant = 'production';
        expect(buildHappierCliInstallCommand({ appVariant })).toBe('curl -fsSL https://happier.dev/install | bash');
    });

    it('can install without the automatic setup handoff when a target-bound setup command follows', () => {
        expect(buildHappierCliInstallCommand({ appVariant: 'production', suppressAutomaticSetup: true }))
            .toBe('curl -fsSL https://happier.dev/install | bash -s -- --yes');
        expect(buildHappierCliInstallCommand({ appVariant: 'preview', suppressAutomaticSetup: true }))
            .toBe('curl -fsSL https://happier.dev/install | bash -s -- --channel preview --yes');
    });

    it('uses the PowerShell installer with the same channel and setup choices for Windows', () => {
        expect(buildHappierCliInstallCommand({ appVariant: 'production', shell: 'powershell' }))
            .toBe('irm https://happier.dev/install.ps1 | iex');
        expect(buildHappierCliInstallCommand({ appVariant: 'production', shell: 'powershell', suppressAutomaticSetup: true }))
            .toBe('& ([scriptblock]::Create((irm https://happier.dev/install.ps1))) -Yes');
        expect(buildHappierCliInstallCommand({ appVariant: 'preview', shell: 'powershell', suppressAutomaticSetup: true }))
            .toBe('& ([scriptblock]::Create((irm https://happier.dev/install.ps1))) -Channel preview -Yes');
        expect(buildHappierCliInstallCommand({ appVariant: 'preview', shell: 'powershell', channelOverride: 'dev' }))
            .toBe('& ([scriptblock]::Create((irm https://happier.dev/install.ps1))) -Channel dev');
    });

    it('maps preview-like overrides to the preview installer channel', () => {
        const appVariant: AppVariant = 'production';
        expect(buildHappierCliInstallCommand({ appVariant, distTagOverride: 'next' })).toBe('curl -fsSL https://happier.dev/install | bash -s -- --channel preview');
        expect(buildHappierCliInstallCommand({ appVariant, distTagOverride: 'preview' })).toBe('curl -fsSL https://happier.dev/install | bash -s -- --channel preview');
        expect(buildHappierCliInstallCommand({ appVariant, distTagOverride: null })).toBe('curl -fsSL https://happier.dev/install | bash');
    });

    it('uses the dev installer and shim when the app release identity resolves to dev', () => {
        expect(buildHappierCliInstallCommand({
            appVariant: 'preview',
            channelOverride: 'dev',
        })).toBe('curl -fsSL https://happier.dev/install | bash -s -- --channel dev');
        expect(buildHappierCliCommandName({
            appVariant: 'preview',
            channelOverride: 'dev',
        })).toBe('hdev');
    });

    it('uses the preview CLI shim for preview-channel manual commands', () => {
        expect(buildHappierCliCommandName({ appVariant: 'preview' })).toBe('hprev');
        expect(buildHappierCliCommandName({ appVariant: 'development' })).toBe('hprev');
        expect(buildHappierCliCommandName({ appVariant: 'production', distTagOverride: 'next' })).toBe('hprev');
        expect(buildHappierCliCommandName({ appVariant: 'production' })).toBe('happier');
    });
});
