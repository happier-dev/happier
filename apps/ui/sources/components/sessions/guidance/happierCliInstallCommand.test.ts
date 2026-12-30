import { describe, expect, it } from 'vitest';

import type { AppVariant } from '@/sync/runtime/appVariant';

import {
    buildHappierCliInstallAndRunCommand,
    buildHappierCliInstallAndRunPowershellCommand,
    buildHappierCliInstallCommand,
    buildHappierCliInstallPowershellCommand,
} from './happierCliInstallCommand';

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

    it('maps preview-like overrides to the preview installer channel', () => {
        const appVariant: AppVariant = 'production';
        expect(buildHappierCliInstallCommand({ appVariant, distTagOverride: 'next' })).toBe('curl -fsSL https://happier.dev/install | bash -s -- --channel preview');
        expect(buildHappierCliInstallCommand({ appVariant, distTagOverride: 'preview' })).toBe('curl -fsSL https://happier.dev/install | bash -s -- --channel preview');
        expect(buildHappierCliInstallCommand({ appVariant, distTagOverride: null })).toBe('curl -fsSL https://happier.dev/install | bash');
    });

    it('supports installing the dev channel when a public release ring override is provided', () => {
        const appVariant: AppVariant = 'production';
        expect(buildHappierCliInstallCommand({ appVariant, publicReleaseRingOverride: 'publicdev' })).toBe(
            'curl -fsSL https://happier.dev/install | bash -s -- --channel dev',
        );
    });
});

describe('buildHappierCliInstallAndRunCommand', () => {
    it('builds Personal Home creation as an explicit post-install command', () => {
        const appVariant: AppVariant = 'production';
        expect(buildHappierCliInstallAndRunCommand({ appVariant }, { action: 'home-create' })).toBe(
            'curl -fsSL https://happier.dev/install | bash -s -- --run home-create',
        );
    });

    it('includes the dev channel when a public release ring override is provided', () => {
        const appVariant: AppVariant = 'production';
        expect(buildHappierCliInstallAndRunCommand({ appVariant, publicReleaseRingOverride: 'publicdev' }, { action: 'home-create' })).toBe(
            'curl -fsSL https://happier.dev/install | bash -s -- --channel dev --run home-create',
        );
    });

    it('includes setup arguments after a -- delimiter for setup actions', () => {
        const appVariant: AppVariant = 'preview';
        expect(buildHappierCliInstallAndRunCommand(
            { appVariant },
            { action: 'setup', args: ['--relay-url', 'https://relay.example.test', '--skip-providers', '--yes'] },
        )).toBe(
            'curl -fsSL https://happier.dev/install | bash -s -- --channel preview --run setup -- --relay-url https://relay.example.test --skip-providers --yes',
        );
    });

    it('supports whitelisted non-setup run actions', () => {
        const appVariant: AppVariant = 'preview';
        expect(buildHappierCliInstallAndRunCommand(
            { appVariant },
            { action: 'auth-login', args: ['--server-url', 'https://relay.example.test', '--persist'] },
        )).toBe(
            'curl -fsSL https://happier.dev/install | bash -s -- --channel preview --run auth-login -- --server-url https://relay.example.test --persist',
        );
    });
});

describe('alpha app install commands', () => {
    const app = { appVariant: 'preview', publicReleaseRingOverride: 'alpha' } as const;

    it('installs the alpha CLI through its own installer instead of stable', () => {
        expect(buildHappierCliInstallCommand(app)).toBe('curl -fsSL https://next.happier.dev/install-alpha | bash');
        expect(buildHappierCliInstallAndRunCommand(app, { action: 'setup', args: ['--yes'] }))
            .toBe('curl -fsSL https://next.happier.dev/install-alpha | bash -s -- --run setup -- --yes');
        expect(buildHappierCliInstallPowershellCommand(app))
            .toBe('& ([ScriptBlock]::Create((irm https://next.happier.dev/install-alpha.ps1)))');
        expect(buildHappierCliInstallAndRunPowershellCommand(app, { action: 'setup', args: ['--yes'] }))
            .toBe('& ([ScriptBlock]::Create((irm https://next.happier.dev/install-alpha.ps1))) -Run setup --yes');
    });
});

describe('buildHappierCliInstallPowershellCommand', () => {
    it('builds a stable-channel PowerShell installer command for production builds', () => {
        const appVariant: AppVariant = 'production';
        expect(buildHappierCliInstallPowershellCommand({ appVariant })).toBe(
            '& ([ScriptBlock]::Create((irm https://happier.dev/install.ps1)))',
        );
    });

    it('includes the preview channel on PowerShell installer commands for preview builds', () => {
        const appVariant: AppVariant = 'preview';
        expect(buildHappierCliInstallPowershellCommand({ appVariant })).toBe(
            '& ([ScriptBlock]::Create((irm https://happier.dev/install.ps1))) -Channel preview',
        );
    });
});

describe('buildHappierCliInstallAndRunPowershellCommand', () => {
    it('builds Personal Home creation as an explicit post-install command', () => {
        const appVariant: AppVariant = 'production';
        expect(buildHappierCliInstallAndRunPowershellCommand({ appVariant }, { action: 'home-create' })).toBe(
            '& ([ScriptBlock]::Create((irm https://happier.dev/install.ps1))) -Run home-create',
        );
    });

    it('passes setup args as trailing arguments (no -- delimiter)', () => {
        const appVariant: AppVariant = 'preview';
        expect(buildHappierCliInstallAndRunPowershellCommand(
            { appVariant },
            { action: 'setup', args: ['--relay-url', 'https://relay.example.test', '--skip-providers', '--yes'] },
        )).toBe(
            '& ([ScriptBlock]::Create((irm https://happier.dev/install.ps1))) -Channel preview -Run setup --relay-url https://relay.example.test --skip-providers --yes',
        );
    });

    it('gives the prompt its own sign-in method back, also when the download fails', () => {
        // Assigning `$null` to an `$env:` variable removes it, so a method that was absent is absent again.
        expect(buildHappierCliInstallAndRunPowershellCommand(
            { appVariant: 'production' }, { action: 'setup', args: ['--yes'], signInMethod: 'web' },
        )).toBe(
            '$happierAuthMethod=$env:HAPPIER_AUTH_METHOD; '
            + "try { $env:HAPPIER_AUTH_METHOD='web'; & ([ScriptBlock]::Create((irm https://happier.dev/install.ps1))) -Run setup --yes } "
            + 'finally { $env:HAPPIER_AUTH_METHOD=$happierAuthMethod }',
        );
    });
});
