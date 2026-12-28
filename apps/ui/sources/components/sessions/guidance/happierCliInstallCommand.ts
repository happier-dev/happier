import type { AppVariant } from '@/sync/runtime/appVariant';
import { resolvePublicReleaseRingLabelForId, type PublicReleaseRingId, type PublicReleaseRingLabel } from '@happier-dev/release-runtime/releaseRings';

// Alpha ships its own installer script; the shared one never installs it.
const ALPHA_INSTALLER_URL = 'https://next.happier.dev/install-alpha';

function toOptionalNonEmptyString(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim().toLowerCase();
    return trimmed.length > 0 ? trimmed : null;
}

function resolveInstallChannel(input: Readonly<{
    appVariant: AppVariant;
    distTagOverride?: unknown;
    publicReleaseRingOverride?: PublicReleaseRingId;
}>): PublicReleaseRingLabel {
    if (input.publicReleaseRingOverride) {
        return resolvePublicReleaseRingLabelForId(input.publicReleaseRingOverride);
    }
    const override = input.distTagOverride === undefined ? undefined : toOptionalNonEmptyString(input.distTagOverride);
    if (override === 'next' || override === 'preview') return 'preview';
    if (input.appVariant === 'production') return 'stable';
    return 'preview';
}

export function buildHappierCliInstallCommand(input: Readonly<{
    appVariant: AppVariant;
    distTagOverride?: unknown;
    publicReleaseRingOverride?: PublicReleaseRingId;
}>): string {
    const channel = resolveInstallChannel(input);
    if (channel === 'alpha') return `curl -fsSL ${ALPHA_INSTALLER_URL} | bash`;
    if (channel === 'preview') {
        return 'curl -fsSL https://happier.dev/install | bash -s -- --channel preview';
    }
    if (channel === 'dev') {
        return 'curl -fsSL https://happier.dev/install | bash -s -- --channel dev';
    }
    return 'curl -fsSL https://happier.dev/install | bash';
}

export type HappierInstallerRunAction =
    | 'home-create'
    | 'setup'
    | 'machine-enroll'
    | 'auth-login'
    | 'daemon-install'
    | 'providers-setup';

/** How the started command signs in: here in the browser, or with the App on a phone. */
export type HappierInstallerSignInMethod = 'web' | 'mobile';

function buildPowershellInstallerInvocation(input: Readonly<{
    channel: PublicReleaseRingLabel;
}>): string {
    if (input.channel === 'alpha') return `& ([ScriptBlock]::Create((irm ${ALPHA_INSTALLER_URL}.ps1)))`;
    const base = '& ([ScriptBlock]::Create((irm https://happier.dev/install.ps1)))';
    if (input.channel === 'preview') return `${base} -Channel preview`;
    if (input.channel === 'dev') return `${base} -Channel dev`;
    return base;
}

export function buildHappierCliInstallAndRunCommand(
    input: Readonly<{
        appVariant: AppVariant;
        distTagOverride?: unknown;
        publicReleaseRingOverride?: PublicReleaseRingId;
    }>,
    run: Readonly<{
        action: HappierInstallerRunAction;
        args?: readonly string[];
        signInMethod?: HappierInstallerSignInMethod;
    }>,
): string {
    const channel = resolveInstallChannel(input);
    const args: string[] = [];

    if (channel === 'preview') args.push('--channel preview');
    if (channel === 'dev') args.push('--channel dev');

    args.push(`--run ${run.action}`);
    if (run.args?.length) args.push(`-- ${run.args.join(' ')}`);
    // The installer owns the installed binary path; its child cannot update this shell's PATH.
    const installerUrl = channel === 'alpha' ? ALPHA_INSTALLER_URL : 'https://happier.dev/install';
    const environment = run.signInMethod ? `HAPPIER_AUTH_METHOD=${run.signInMethod} ` : '';
    return `curl -fsSL ${installerUrl} | ${environment}bash -s -- ${args.join(' ')}`;
}

export function buildHappierCliInstallPowershellCommand(input: Readonly<{
    appVariant: AppVariant;
    distTagOverride?: unknown;
    publicReleaseRingOverride?: PublicReleaseRingId;
}>): string {
    const channel = resolveInstallChannel(input);
    return buildPowershellInstallerInvocation({ channel });
}

export function buildHappierCliInstallAndRunPowershellCommand(
    input: Readonly<{
        appVariant: AppVariant;
        distTagOverride?: unknown;
        publicReleaseRingOverride?: PublicReleaseRingId;
    }>,
    run: Readonly<{
        action: HappierInstallerRunAction;
        args?: readonly string[];
        signInMethod?: HappierInstallerSignInMethod;
    }>,
): string {
    const channel = resolveInstallChannel(input);
    const args = run.args?.length ? ` ${run.args.join(' ')}` : '';
    const command = `${buildPowershellInstallerInvocation({ channel })} -Run ${run.action}${args}`;
    if (!run.signInMethod) return command;
    // PowerShell has no variable for one command only. The prompt stays open, so it gets its former value (or none) back.
    return `$happierAuthMethod=$env:HAPPIER_AUTH_METHOD; try { $env:HAPPIER_AUTH_METHOD='${run.signInMethod}'; ${command} } `
        + 'finally { $env:HAPPIER_AUTH_METHOD=$happierAuthMethod }';
}
