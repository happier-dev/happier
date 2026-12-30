import { Platform } from 'react-native';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import type { ManagedMachineEnrollmentIdentityV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { resolveRemoteHomeApplicationCarrier } from '@happier-dev/cli-common/homeEnrollment';
import { readMachineProvisionerHostAvailability } from '@happier-dev/cli-common/machines/managed/provisioners';
import type { GuestCliIdentityV1 } from '@happier-dev/protocol/features';
import { splitSshHostPort } from '@happier-dev/protocol/ssh/sshTarget';
import { MANAGED_GUEST_CLI_REMOTE_PAYLOAD_CAPABILITIES, prepareManagedGuestCliPayloadInstallAndRunCommand } from '@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap';
import type { SshCredentialsDraft } from '@/components/ssh/SshCredentialsFields';
import { config } from '@/config';
import { resolveAppVariant } from '@/sync/runtime/appVariant';
import { resolvePreferredPublicReleaseRingIdForCurrentApp } from '@/sync/runtime/resolvePublicReleaseRing';
import { t, type TranslationKeyNoParams } from '@/text';
import {
    buildHappierCliInstallAndRunCommand,
    buildHappierCliInstallAndRunPowershellCommand,
} from '@/components/sessions/guidance/happierCliInstallCommand';

export const MACHINE_ADD_COMMAND_OS = ['macos', 'linux', 'windows'] as const;
export type MachineAddCommandOs = typeof MACHINE_ADD_COMMAND_OS[number];
type AvailableSetupHandoffTarget =
    | Readonly<{ kind: 'https'; homeUrl: string; renderPayloadCommand?: (runCommand: string, environment?: string) => string }>
    | Readonly<{ kind: 'account_service' }>
    | Readonly<{ kind: 'descriptor_file_required' }>;
/**
 * Why there is no command, typed so the presenter says it in the person's language
 * (`describeMachineAddCommandUnavailable`). `payload_needs_https`: an HTTPS address other machines can reach
 * is the remedy (the Home's reach setting).
 */
export type MachineAddCommandUnavailableReason =
    | 'home_reading' | 'home_unreadable' | 'cli_undeclared'
    | 'payload_not_shared' | 'payload_needs_https' | 'payload_not_for_target';
export type WebDesktopSetupHandoffTarget = AvailableSetupHandoffTarget
    | Readonly<{ kind: 'unavailable'; code: 'guest_payload_missing'; reason: 'payload_not_shared' | 'payload_needs_https' | 'payload_not_for_target' }>
    | Readonly<{ kind: 'unavailable'; code: 'guest_cli_identity_unavailable'; reason: 'home_reading' | 'home_unreadable' | 'cli_undeclared' }>
    | Readonly<{ kind: 'unavailable'; code: 'home_not_guest_reachable' }>;
type UnavailableSetupHandoffTarget = Extract<WebDesktopSetupHandoffTarget, { kind: 'unavailable' }>;

const UNAVAILABLE_REASON_TEXT_KEY = {
    home_reading: 'addFlows.commandHomeReading',
    home_unreadable: 'addFlows.commandHomeUnreadable',
    cli_undeclared: 'addFlows.commandCliUndeclared',
    payload_not_shared: 'addFlows.commandPayloadNotShared',
    payload_needs_https: 'addFlows.homeNeedsHttpsTitle',
    payload_not_for_target: 'addFlows.commandPayloadNotForSystem',
} as const satisfies Readonly<Record<MachineAddCommandUnavailableReason, TranslationKeyNoParams>>;

/**
 * The one sentence a person reads for a missing command: the outcome and what still works. `overSsh`: they are already
 * adding it over SSH, which needs the same install command, so only the Home link is left to offer.
 */
export function describeMachineAddCommandUnavailable(target: UnavailableSetupHandoffTarget, overSsh = false): string {
    if (overSsh && 'reason' in target && target.reason === 'payload_not_shared') return t('addFlows.commandPayloadNotSharedOverSsh');
    return 'reason' in target ? t(UNAVAILABLE_REASON_TEXT_KEY[target.reason]) : t('homeGovernance.reach.noAddress');
}
export type MachineAddHomeTarget = Readonly<{
    descriptor: HomeConnectionDescriptorV1 | null;
    guestCli?: GuestCliIdentityV1;
    /** Whether the Home's feature answer that carries `guestCli` has arrived; absent means it has. */
    homeFeatures?: 'loading' | 'ready' | 'unreadable';
    fallbackHomeUrl: string | null;
    /** Another computer and SSH targets cannot use this computer's loopback route. */
    remote?: boolean;
    /** The Home offers certificate sign-in, so its gateway may ask a joining computer for a certificate. */
    certificateSignIn?: boolean;
}>;

/** Resolve the carrier and the installer for the selected operating system. */
export function resolveWebDesktopSetupHandoffTarget(params: MachineAddHomeTarget & Readonly<{ os: MachineAddCommandOs }>): WebDesktopSetupHandoffTarget {
    const isAlpha = resolvePreferredPublicReleaseRingIdForCurrentApp() === 'alpha';
    const guestCli = params.guestCli;
    if (!isAlpha) {
        const delivery = readMachineProvisionerHostAvailability({ host: 'browser', guestCli, personRunsInstaller: true,
            ...MANAGED_GUEST_CLI_REMOTE_PAYLOAD_CAPABILITIES });
        if (!delivery.available && delivery.code === 'guest_cli_identity_unavailable') return {
            kind: 'unavailable', code: delivery.code, reason: params.homeFeatures === 'loading' ? 'home_reading'
                : params.homeFeatures === 'unreadable' ? 'home_unreadable' : 'cli_undeclared',
        };
        if (!delivery.available) return { kind: 'unavailable', code: 'guest_payload_missing', reason: 'payload_not_shared' };
    }
    let target: AvailableSetupHandoffTarget;
    if (params.remote) {
        const remote = resolveRemoteHomeApplicationCarrier(params.descriptor ?? {
            endpoints: params.fallbackHomeUrl ? [{ kind: 'https', url: params.fallbackHomeUrl }] : [],
        });
        if (remote.kind === 'unavailable') return remote;
        target = remote.kind === 'https' ? { kind: 'https', homeUrl: remote.url } : { kind: 'descriptor_file_required' };
    } else if (params.descriptor) {
        const https = params.descriptor.endpoints.find((endpoint) => endpoint.kind === 'https');
        target = https ? { kind: 'https', homeUrl: https.url } : { kind: 'descriptor_file_required' };
    } else {
        const url = String(params.fallbackHomeUrl ?? '').trim();
        target = url ? { kind: 'https', homeUrl: url } : { kind: 'account_service' };
    }
    if (guestCli?.source !== 'home-payload' || (isAlpha && guestCli.channel !== 'alpha')) return target;
    if (target.kind !== 'https') return isAlpha ? target : { kind: 'unavailable', code: 'guest_payload_missing', reason: 'payload_needs_https' };
    // The managed archive contract supports Linux/macOS.
    const renderPayloadCommand = params.os === 'windows' ? null : prepareManagedGuestCliPayloadInstallAndRunCommand({
        homeUrl: target.homeUrl, guestCli, os: params.os === 'macos' ? 'darwin' : 'linux',
    });
    if (renderPayloadCommand) return { ...target, renderPayloadCommand };
    return isAlpha ? target : { kind: 'unavailable', code: 'guest_payload_missing', reason: 'payload_not_for_target' };
}

/** Whether this system's command installs the CLI the Home itself serves, not a published release. */
export function installsCliFromHome<T extends WebDesktopSetupHandoffTarget>(
    target: T,
): target is T & Readonly<{ kind: 'https'; renderPayloadCommand: (runCommand: string, environment?: string) => string }> {
    return target.kind === 'https' && target.renderPayloadCommand !== undefined;
}

export function detectClientCommandOs(userAgent: string | null = typeof navigator === 'undefined' ? null : navigator.userAgent): MachineAddCommandOs | null {
    if (!userAgent || /Android|iPhone|iPad|iPod/i.test(userAgent)) return null;
    if (/Windows/i.test(userAgent)) return 'windows';
    if (/Macintosh|Mac OS X/i.test(userAgent)) return 'macos';
    if (/Linux/i.test(userAgent)) return 'linux';
    return null;
}

export type MachineAddCommandInput = MachineAddHomeTarget & Readonly<{
    os: MachineAddCommandOs;
}> & (Readonly<{ kind: 'joinHome'; skipProviders?: boolean }>
    | Readonly<{ kind: 'sshMachine'; sshDraft: SshCredentialsDraft; enrollmentIdentity?: ManagedMachineEnrollmentIdentityV1 }>);

function quoteShellValue(value: string, os: MachineAddCommandOs): string {
    if (/^[A-Za-z0-9_./:@=+-]+$/.test(value)) return value;
    return os === 'windows' ? `'${value.replace(/'/g, "''")}'` : `'${value.replace(/'/g, "'\"'\"'")}'`;
}

export function buildMachineAddCommand(input: MachineAddCommandInput, target: AvailableSetupHandoffTarget): string;
export function buildMachineAddCommand(input: MachineAddCommandInput): string | null;
export function buildMachineAddCommand(input: MachineAddCommandInput, target = resolveWebDesktopSetupHandoffTarget(input)): string | null {
    if (target.kind === 'unavailable') return null;
    const args = target.kind === 'https' ? ['--home-url', target.homeUrl]
        : target.kind === 'descriptor_file_required' ? ['--home-descriptor-file', './happier-home.json'] : [];
    if (input.kind === 'joinHome') {
        if (input.skipProviders) args.push('--skip-providers');
    } else {
        const draft = input.sshDraft;
        const address = splitSshHostPort(draft.host);
        const port = draft.port.trim() || address.port;
        args.push('--ssh-host', address.host);
        if (draft.username.trim()) args.push('--ssh-user', draft.username.trim());
        if (port) args.push('--ssh-port', port);
        args.push('--ssh-auth', draft.authMode);
        if (draft.authMode === 'keyfile') args.push('--identity-file', draft.identityFilePath.trim());
        const identity = input.enrollmentIdentity;
        // Keep the public installer's personal command usable by older released CLIs.
        if (identity) args.push('--role', identity.role);
        if (identity?.kind === 'dedicatedDaemonUser') {
            args.push('--admin-access', identity.adminAccessAtCreation);
            if (identity.adminAccessAtCreation === 'ask' && identity.administrator) {
                args.push('--administrator', identity.administrator.username);
            }
        }
        args.push('--yes');
    }
    const descriptorJson = target.kind === 'descriptor_file_required' && input.descriptor ? JSON.stringify(input.descriptor) : null;
    const descriptorPath = input.os === 'windows' ? '$happierHomeDescriptor' : '"$happier_home_descriptor"';
    // Whoever copies this is in the App already, so the approval opens there. A certificate Home may sign the
    // computer in by itself, which only happens while no way is named.
    const signInMethod = input.kind !== 'joinHome' || input.certificateSignIn ? undefined : Platform.OS === 'web' ? 'web' : 'mobile';
    const action = input.kind === 'joinHome' ? 'setup' : 'machine-enroll';
    const quotedArgs = args.map((arg, index) => descriptorJson && index === 1 ? descriptorPath : quoteShellValue(arg, input.os));
    if (installsCliFromHome(target)) {
        // A Home payload invokes the binary directly, without the installer's action mapping.
        const cliCommand = input.kind === 'joinHome' ? 'setup' : 'machine enroll';
        return target.renderPayloadCommand([cliCommand, ...quotedArgs].join(' '), signInMethod && `HAPPIER_AUTH_METHOD=${signInMethod}`);
    }
    const command = (input.os === 'windows' ? buildHappierCliInstallAndRunPowershellCommand : buildHappierCliInstallAndRunCommand)({
        appVariant: resolveAppVariant({ appVariant: config.variant, envAppEnv: process.env.APP_ENV, envExpoPublicAppEnv: process.env.EXPO_PUBLIC_APP_ENV }) ?? 'production',
        distTagOverride: config.cliNpmDistTag,
        publicReleaseRingOverride: resolvePreferredPublicReleaseRingIdForCurrentApp(),
    }, { action, args: quotedArgs, signInMethod });
    if (!descriptorJson) return command;
    // The installer consumes stdin; provision the public descriptor before invoking
    // the existing --home-descriptor-file grammar on either supported shell.
    const contents = quoteShellValue(descriptorJson, input.os);
    return input.os === 'windows'
        ? `$happierHomeDescriptor = [System.IO.Path]::GetTempFileName(); [System.IO.File]::WriteAllText($happierHomeDescriptor, ${contents}); if ($?) { ${command} }`
        : `happier_home_descriptor=$(mktemp) && printf '%s' ${contents} > "$happier_home_descriptor" && ${command}`;
}
