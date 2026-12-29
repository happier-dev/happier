import type { JsonValue } from '@happier-dev/protocol';
import { resolvePublicReleaseRingLabelForId, type PublicReleaseRingId, type PublicReleaseRingLabel } from '@happier-dev/release-runtime/releaseRings';
import type { ManagedNativeBootstrapIO } from '../../systemTasks/kinds/managedMachineEnrollment.js';
import type { ManagedNativeInvocation } from './reconcile.js';
import { ManagedMachineControllerError } from './controllerErrors.js';
import { MachineProvisionerNativeExecResultV1Schema, MachineProvisionerPutFileResultV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { encodeBase64, decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createActionExecuteFailureError, readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readGuestCliFailureOutput } from '@happier-dev/protocol/ssh/commandFailure';
import { SystemTaskExecutionError } from '../../systemTasks/runSystemTask.js';
import { AcquireResultV1Schema, projectMachineProvisionerGuestCommandFailure, type ManagedBootstrapCarrierV1, type ManagedGuestPlatformV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import type { ValidatedLaunchSnapshotV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { safeBashSingleQuote } from '../../ssh/shellQuote.js';
import { REMOTE_SHA256_FILE_FUNCTION } from '../../ssh/shellSha256.js';
import { buildInstalledHappierInvocationCommand, buildRemoteHappierInvocationCommand } from '../../systemTasks/ssh/remoteBootstrapCommandBuilder.js';
import { normalizeRemoteFirstPartyHomeDir, normalizeRemoteReleaseArch, normalizeRemoteReleaseOs, resolveRemoteInstalledFirstPartyBinaryPath } from '../../systemTasks/ssh/remoteFirstPartyInstallPath.js';

type NativeCarrier = Extract<ManagedBootstrapCarrierV1, { kind: 'native' }>;
type NativeGuestHome = NonNullable<NativeCarrier['guestHome']>;

export const MANAGED_GUEST_PROCESS_ENV = 'HAPPIER_MANAGED_GUEST_PROCESS';

/** Pass the applied launch placement to the daemon, including across detached startup. */
export function buildManagedNativeGuestDaemonCommand(input: Parameters<typeof buildRemoteHappierInvocationCommand>[0]): string {
    return `exec env ${MANAGED_GUEST_PROCESS_ENV}=1 ${buildRemoteHappierInvocationCommand(input)}`;
}

/** Enrollment and retained Start use the same namespace. */
export function buildManagedNativeGuestCommand(command: string, guestHome?: Pick<NativeGuestHome, 'homeDir' | 'happyHomeDir'>): string {
    return guestHome
        ? `export HOME=${safeBashSingleQuote(guestHome.homeDir)} HAPPIER_HOME_DIR=${safeBashSingleQuote(guestHome.happyHomeDir)}; cd ${safeBashSingleQuote(guestHome.homeDir)} && ${command}`
        : command;
}

function readNativeDaemonStartFailure(stdout: string): string | undefined {
    try {
        const result: unknown = JSON.parse(stdout);
        if (!result || typeof result !== 'object' || !('ok' in result) || result.ok !== false || !('error' in result)) return;
        // The daemon start CLI emits these refusal codes. Drop its message and other guest output.
        if (result.error === 'installed_background_service_conflict' || result.error === 'owner_conflict'
            || result.error === 'start_failed') return result.error;
    } catch { /* A carrier can fail before the CLI emits JSON. */ }
}

/** Reuse the installed identity; starting a retained guest never installs or pairs. */
export async function startManagedNativeGuestDaemon(input: Readonly<{
    native: ManagedNativeBootstrapIO;
    /** Setup just placed this one. Without it, the guest's installed Happier starts. */
    installed?: Readonly<{ binaryPath: string; channel: PublicReleaseRingLabel }>;
    channel?: PublicReleaseRingId;
    guestHome?: NativeGuestHome; signal?: AbortSignal; timeoutMs?: number;
}>): Promise<void> {
    input.signal?.throwIfAborted();
    const channel = input.channel === 'alpha' ? input.channel : undefined;
    const installed = input.installed ?? (channel && input.guestHome ? {
        channel: resolvePublicReleaseRingLabelForId(channel),
        binaryPath: resolveRemoteInstalledFirstPartyBinaryPath({ componentId: 'happier-cli', channel,
            remoteHomeDir: input.guestHome.happyHomeDir }),
    } : undefined);
    const daemonCommand = (args: readonly string[]) => installed ? buildManagedNativeGuestDaemonCommand({ ...installed, args })
        : buildInstalledHappierInvocationCommand({ args, channel, envAssignments: [`${MANAGED_GUEST_PROCESS_ENV}=1`] });
    const detachedCommand = daemonCommand(['daemon', 'start', '--json']);
    const configured = await input.native.exec({
        command: buildManagedNativeGuestCommand(input.guestHome
            ? daemonCommand(['daemon', 'start-sync']) : detachedCommand, input.guestHome),
        signal: input.signal, timeoutMs: input.timeoutMs,
        ...(input.guestHome ? { processConfig: {
            environment: { HOME: input.guestHome.homeDir, HAPPIER_HOME_DIR: input.guestHome.happyHomeDir },
            detachedDaemonStartArgv: ['sh', '-c', buildManagedNativeGuestCommand(detachedCommand, input.guestHome)],
        } } : {}),
    });
    input.signal?.throwIfAborted();
    if (configured.status === 0) return;
    const error = readNativeDaemonStartFailure(configured.stdout);
    if (!input.guestHome && error === 'installed_background_service_conflict') {
        // The guest CLI identified its installed owner. Start that service without changing its definition.
        const args = ['daemon', 'service', 'start', '--json'];
        const service = await input.native.exec({
            command: installed ? buildRemoteHappierInvocationCommand({ ...installed, args }) : buildInstalledHappierInvocationCommand({ args, channel }),
            signal: input.signal, timeoutMs: input.timeoutMs ?? null,
        });
        input.signal?.throwIfAborted();
        if (service.status === 0) return;
        const cause = readGuestCliFailureOutput(service.stdout, service.stderr);
        throw new SystemTaskExecutionError(cause?.guestCliCode ?? 'remote_command_failed',
            'The installed guest daemon service failed to start.');
    }
    throw new SystemTaskExecutionError(error ?? 'remote_command_failed', 'The native daemon startup was not confirmed.');
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { ignoreBOM: true });

/** Adapt the provider's native byte/exec roles to the one shared enrollment recipe. */
export function createManagedNativeBootstrapIO(correlation: Readonly<{ resource: Readonly<{ value: JsonValue }> }>, invoke: ManagedNativeInvocation,
    wrapCommand?: (command: string) => string): ManagedNativeBootstrapIO {
    const run = async (request: Parameters<ManagedNativeBootstrapIO['exec']>[0],
        stdin: Uint8Array | undefined = request.input === undefined ? undefined : utf8Encoder.encode(request.input)) => {
        const result = MachineProvisionerNativeExecResultV1Schema.parse(await invoke('exec', {
            resource: correlation.resource.value, argv: ['sh', '-c', wrapCommand?.(request.command) ?? request.command],
            ...(request.allowWake === false ? { allowWake: false } : {}),
            ...(stdin === undefined ? {} : { inputBase64: encodeBase64(stdin) }),
            ...(request.processConfig ? { processConfig: request.processConfig } : {}),
        }, request));
        if ('kind' in result) {
            if (!request.processConfig) throw new SystemTaskExecutionError('provider_unavailable',
                'Native guest command failed (process configured without completion).',
                { cause: new ManagedMachineControllerError('native_boot_unconfirmed') });
            return { status: 0, stdout: '', stderr: '' };
        }
        if (request.processConfig) throw new ManagedMachineControllerError('native_boot_unconfirmed');
        if (result.termination.requestedBy.kind !== 'none' || result.termination.observed.kind !== 'exit'
            || result.stdoutTruncated || result.stderrTruncated) {
            const { requestedBy, observed } = result.termination;
            const facts = [`requested ${requestedBy.kind}`, `observed ${observed.kind}`,
                ...(observed.kind === 'exit' ? [`exit ${observed.exitCode}`] : []),
                `stdout truncated ${result.stdoutTruncated}`, `stderr truncated ${result.stderrTruncated}`];
            if (requestedBy.kind === 'dispose' && requestedBy.reason) facts.push(`dispose reason ${requestedBy.reason}`);
            if (observed.kind === 'failed') {
                const code = readUnexpectedActionErrorDiagnosticV1({ code: observed.diagnostic.code }).errorCode;
                if (code !== null) facts.push(`code ${code}`);
            }
            throw new SystemTaskExecutionError('provider_unavailable', `Native guest command failed (${facts.join('; ')}).`,
                { cause: new ManagedMachineControllerError('native_boot_unconfirmed') });
        }
        return { status: result.termination.observed.exitCode,
            stdout: utf8Decoder.decode(decodeBase64(result.stdoutBase64)),
            stderr: utf8Decoder.decode(decodeBase64(result.stderrBase64)) };
    };
    return {
        exec: request => run(request),
        putFile: async request => {
            if (wrapCommand) {
                // A provider's putFile runs as its login. Send private guest files through the selected user's stdin.
                const path = safeBashSingleQuote(request.path);
                const result = await run({ command: `umask 077; cat > ${path} && chmod 600 ${path}`, signal: request.signal }, request.bytes);
                if (result.status !== 0) throw new ManagedMachineControllerError('remote_command_failed', undefined,
                    { kind: 'managedNative', nativeCause: projectMachineProvisionerGuestCommandFailure({
                        command: 'run', exitCode: result.status, stderr: result.stderr,
                    }) });
                return;
            }
            const result = MachineProvisionerPutFileResultV1Schema.parse(await invoke('putFile', {
                resource: correlation.resource.value, guestPath: request.path, bytesBase64: encodeBase64(request.bytes),
            }, request));
            if (result.kind !== 'confirmed') throw new ManagedMachineControllerError(result.code ?? 'provider_unavailable', undefined,
                result.nativeCause ? { kind: 'managedNative', nativeCause: result.nativeCause } : undefined,
                undefined, result.kind === 'unknown' ? new ManagedMachineControllerError('native_boot_unconfirmed') : undefined);
        },
    };
}

export type ManagedGuestPlatform = Readonly<ManagedGuestPlatformV1>;

export async function resolveManagedNativeGuestStartup(
    carrier: NativeCarrier,
    exec: ManagedNativeBootstrapIO['exec'],
    signal?: AbortSignal,
    channel?: PublicReleaseRingId,
): Promise<Readonly<{ home?: NativeGuestHome; platform?: ManagedGuestPlatform }>> {
    const defaultHome = (homeDir: string) => normalizeRemoteFirstPartyHomeDir(undefined, channel)
        .replace(/^\$HOME/u, () => homeDir.replace(/\/$/u, ''));
    if (carrier.guestHome) {
        const { homeDir } = carrier.guestHome;
        return { home: channel === 'alpha' ? { ...carrier.guestHome, happyHomeDir: defaultHome(homeDir) } : carrier.guestHome };
    }
    if (carrier.daemonStartup !== 'native-process') return {};
    const platform = await probeManagedNativeGuestPlatform(exec, signal);
    return { platform, home: { homeDir: platform.home, happyHomeDir: defaultHome(platform.home), daemonStartup: carrier.daemonStartup } };
}

export const MANAGED_NATIVE_GUEST_PLATFORM_COMMAND = 'uname -s; uname -m; printf "%s\\n" "$HOME"';

function sessionHolderPlacementFailure(result: Readonly<{ status: number | null; stderr?: string }>) {
    return createActionExecuteFailureError({
        ok: false,
        // SSH answers 255 when it got no connection, so no command ran there.
        ...(result.status === 255
            ? { errorCode: 'workspace_target_unavailable', error: 'The server this folder is on can’t be reached' }
            : { errorCode: 'remote_command_failed', error: 'Session holder placement command failed in the guest.' }),
        details: { kind: 'managedNative', nativeCause: projectMachineProvisionerGuestCommandFailure({
            command: 'run', exitCode: result.status, stderr: result.stderr,
        }) },
    });
}

/** The one guest platform probe (enrollment and Session holder bootstrap). */
export async function probeManagedNativeGuestPlatform(
    exec: ManagedNativeBootstrapIO['exec'],
    signal?: AbortSignal,
    forSessionHolder?: 'session-holder',
): Promise<ManagedGuestPlatform> {
    const platform = await exec({ command: MANAGED_NATIVE_GUEST_PLATFORM_COMMAND, signal });
    if (platform.status !== 0) throw forSessionHolder ? sessionHolderPlacementFailure(platform)
        : new SystemTaskExecutionError('remote_command_failed', 'Native guest platform could not be observed.');
    const [os, arch, home] = platform.stdout.trim().split(/\r?\n/u);
    let platformIdentity: Omit<ManagedGuestPlatform, 'home'>;
    try {
        platformIdentity = { os: normalizeRemoteReleaseOs(os), arch: normalizeRemoteReleaseArch(arch) };
    } catch (error) {
        if (!forSessionHolder) throw error;
        throw new SystemTaskExecutionError('session_holder_unavailable', 'This guest platform does not support a Session holder.');
    }
    if (!home?.startsWith('/')) throw new SystemTaskExecutionError('provider_unavailable', 'Native guest home could not be observed.');
    return { ...platformIdentity, home };
}

/** Prepares an existing guest for Home admission without starting it or delivering artifacts. */
export async function prepareManagedWorkspaceAttachment(input: Readonly<{
    managedId: string;
    launch: Pick<ValidatedLaunchSnapshotV1, 'provider' | 'schemaVersion' | 'choices'>;
    invoke: ManagedNativeInvocation;
    signal?: AbortSignal;
}>) {
    const { launch, signal, invoke } = input;
    signal?.throwIfAborted();
    const result = AcquireResultV1Schema.parse(await invoke('acquire', { managedId: input.managedId, launch: launch.choices }, { signal }));
    if (result.kind === 'rejected') throw new ManagedMachineControllerError(result.code, undefined,
        result.nativeCause ? { kind: 'managedNative', nativeCause: result.nativeCause } : undefined);
    if (result.kind !== 'bound' || result.startPending || result.resource.origin === 'created'
        || result.resource.contributionRef.pluginId !== launch.provider.pluginId
        || result.resource.contributionRef.localId !== launch.provider.localId
        || result.resource.schemaVersion !== launch.schemaVersion) throw new ManagedMachineControllerError('resource_mismatch');
    const { resource } = result;
    const io = createManagedNativeBootstrapIO({ resource }, invoke);
    const platform = await probeManagedNativeGuestPlatform(request => io.exec({ ...request, allowWake: false }), signal, 'session-holder')
        .catch((error: unknown) => {
            if (!(error instanceof SystemTaskExecutionError) || error.code !== 'session_holder_unavailable') throw error;
            throw ManagedMachineControllerError.fromActionFailure({ ok: false, errorCode: error.code, error: error.message },
                MANAGED_ACQUIRE_ACTION_ID_V1);
        });
    signal?.throwIfAborted();
    return { resource, platform };
}

export type SessionHolderArtifact = Readonly<{ bytes: Uint8Array; sha256: string }>;
export type ManagedGuestSessionHolder = Readonly<{ holderPath: string; helperPath: string; socketDirectory: string; platform: ManagedGuestPlatform }>;

type GuestHolderStamp = Readonly<{ identity: string; files: Readonly<Record<'holder' | 'helper', string>> }>;
export type VerifiedManagedGuestSessionHolder = Readonly<{
    placement: ManagedGuestSessionHolder;
    version: string;
    holderDigest: string;
    helperDigest: string;
    stamp: GuestHolderStamp;
}>;

const HOLDER_STAMP_PREFIX = 'holder-placement-v1\n';

function readGuestHolderStamp(output: string, home: string): GuestHolderStamp | undefined {
    const offset = output.indexOf(HOLDER_STAMP_PREFIX);
    if (offset < 0) return;
    const lines = output.slice(offset + HOLDER_STAMP_PREFIX.length).split('\n', 10);
    const [boot = '', pid = '', mount = '', initStart = '', uid = '', user, guestHome, socket = '', holder, helper] = lines;
    if (!/^[\da-f-]{36}$/u.test(boot) || !/^pid:\[\d+\]$/u.test(pid)
        || !/^mnt:\[\d+\]$/u.test(mount) || !/^\d+$/u.test(initStart) || !/^\d+$/u.test(uid) || !user || guestHome !== home
        || !/^\d+:\d+:\d+:700$/u.test(socket) || !holder || !helper) return;
    return { identity: lines.slice(0, 8).join('\n'), files: { holder, helper } };
}

function hasGuestHolderFileStamp(stamp: string): boolean {
    // GNU stat exposes inode change time at nanosecond precision. A guest
    // lacking that evidence uses the ordinary digest-based delivery.
    return /^\d+:\d+:[\da-f]+:\d+:.*\.\d{9} [+-]\d{4}$/u.test(stamp);
}

function guestHolderStampCommand({ holderPath, helperPath, socketDirectory }: ManagedGuestSessionHolder): string {
    const q = safeBashSingleQuote;
    return `( export LC_ALL=C TZ=UTC0; set -f;
        boot=$(cat /proc/sys/kernel/random/boot_id) &&
        pid=$(readlink /proc/self/ns/pid) && mount=$(readlink /proc/self/ns/mnt) &&
        IFS= read -r init </proc/1/stat &&
        uid=$(id -u) && user=$(id -un) &&
        [ -d ${q(socketDirectory)} ] && [ ! -L ${q(socketDirectory)} ] &&
        socket=$(stat -c '%d:%i:%u:%a' -- ${q(socketDirectory)}) || exit 1;
        # Field 22, counted after the PID and parenthesized process name.
        set -- \${init##*) };
        file_stamp() {
            if [ -f "$1" ] && [ ! -L "$1" ] && [ -x "$1" ]; then
                stat -c '%d:%i:%f:%s:%z' -- "$1" || printf '%s\\n' '-';
            else printf '%s\\n' '-'; fi;
        }
        printf '%s\\n' holder-placement-v1 "$boot" "$pid" "$mount" "\${20}" "$uid" "$user" "$HOME" "$socket";
        file_stamp ${q(holderPath)};
        file_stamp ${q(helperPath)};
    ) 2>/dev/null || :`;
}

/** Portable (this barrel is also bundled for the web UI): Web Crypto, no `node:` import. */
function stagingSuffix(): string {
    return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(6)), byte => byte.toString(16).padStart(2, '0')).join('');
}

const SESSION_HOLDER_FILES = { holder: 'happier-session-holder', helper: 'happier-process-custody' } as const;

/**
 * Places the Session holder and the process-custody helper in a guest
 * that runs no Happier daemon (placement "target"), through the provider's
 * `exec` and `putFile` roles: `~/.happier/holder/<version>/`, each file verified
 * by sha256 inside the guest before it is promoted. Files already present with
 * the expected digest are reused. The architecture comes from the shared probe;
 * Linux binaries are static; Darwin binaries use the platform's libSystem.
 */
export async function ensureManagedGuestSessionHolder(input: Readonly<{
    io: Pick<ManagedNativeBootstrapIO, 'exec' | 'putFile'>;
    version: string;
    platform?: ManagedGuestPlatform;
    resolveArtifacts(platform: ManagedGuestPlatform): Promise<Readonly<{ holder: SessionHolderArtifact; helper: SessionHolderArtifact }>>;
    signal?: AbortSignal;
    previous?: VerifiedManagedGuestSessionHolder;
    retainVerification?: (verified: VerifiedManagedGuestSessionHolder) => void;
}>): Promise<ManagedGuestSessionHolder> {
    if (!/^[A-Za-z0-9._+-]+$/u.test(input.version)) throw new SystemTaskExecutionError('invalid_request', 'Session holder version is not a plain name.');
    const run = async (command: string) => {
        const result = await input.io.exec({ command, signal: input.signal });
        if (result.status !== 0) throw sessionHolderPlacementFailure(result);
        return result.stdout;
    };
    const previous = input.previous;
    let prefetchedArtifacts: Readonly<{
        platform: ManagedGuestPlatform;
        artifacts: Awaited<ReturnType<typeof input.resolveArtifacts>>;
    }> | undefined;
    if (previous?.version === input.version) {
        const [stampResult, expectedResult] = await Promise.allSettled([
            run(guestHolderStampCommand(previous.placement)),
            input.resolveArtifacts(previous.placement.platform),
        ]);
        if (stampResult.status === 'rejected') throw stampResult.reason;
        if (expectedResult.status === 'fulfilled') {
            prefetchedArtifacts = { platform: previous.placement.platform, artifacts: expectedResult.value };
        }
        const stamp = readGuestHolderStamp(stampResult.value, previous.placement.platform.home);
        if (stamp?.identity === previous.stamp.identity
            && stamp.files.holder === previous.stamp.files.holder && stamp.files.helper === previous.stamp.files.helper) {
            if (expectedResult.status === 'rejected') throw expectedResult.reason;
            input.signal?.throwIfAborted();
            if (expectedResult.value.holder.sha256 === previous.holderDigest && expectedResult.value.helper.sha256 === previous.helperDigest) {
                return previous.placement;
            }
        }
    }
    const platform = (previous ? undefined : input.platform) ?? await probeManagedNativeGuestPlatform(input.io.exec, input.signal, 'session-holder');
    const q = safeBashSingleQuote;
    const directory = `${platform.home}/.happier/holder/${input.version}`;
    const socketDirectory = `${platform.home}/.happier/holder/run`;
    const holderPath = `${directory}/${SESSION_HOLDER_FILES.holder}`;
    const helperPath = `${directory}/${SESSION_HOLDER_FILES.helper}`;
    const placement = { holderPath, helperPath, socketDirectory, platform };
    const stampCommand = input.retainVerification && platform.os === 'linux' ? guestHolderStampCommand(placement) : undefined;
    const artifactsPromise = prefetchedArtifacts
        && prefetchedArtifacts.platform.os === platform.os
        && prefetchedArtifacts.platform.arch === platform.arch
        && prefetchedArtifacts.platform.home === platform.home
        ? Promise.resolve(prefetchedArtifacts.artifacts)
        : input.resolveArtifacts(platform);
    // Setup errors remain fatal. Digest inspection may return some rows and
    // fail for missing files, so only its exit status is ignored.
    const [artifactsResult, inspectionResult] = await Promise.allSettled([
        artifactsPromise,
        run(`umask 077; mkdir -p ${q(directory)} ${q(socketDirectory)} && chmod 700 ${q(socketDirectory)} && {
        ${stampCommand ? `${stampCommand};` : ''}
        (${REMOTE_SHA256_FILE_FUNCTION}; cd ${q(directory)} && sha256_files ${Object.values(SESSION_HOLDER_FILES).map(q).join(' ')} 2>/dev/null) || :;
    }`),
    ]);
    if (artifactsResult.status === 'rejected') throw artifactsResult.reason;
    if (inspectionResult.status === 'rejected') throw inspectionResult.reason;
    const artifacts = artifactsResult.value;
    const inspection = inspectionResult.value;
    let stamp = stampCommand ? readGuestHolderStamp(inspection, platform.home) : undefined;
    const present = new Map(Array.from(inspection.matchAll(/^([\da-f]{64})\s+([^\s]+)$/gmu), ([, digest, name]) => [name, digest]));
    const files = Object.keys(SESSION_HOLDER_FILES) as (keyof typeof SESSION_HOLDER_FILES)[];
    const needsPromotion = files.filter(key => present.get(SESSION_HOLDER_FILES[key]) !== artifacts[key].sha256);
    const stagedFiles = needsPromotion
        .map(key => {
            const name = SESSION_HOLDER_FILES[key];
            return { name, path: `${directory}/.${name}.${stagingSuffix()}`, ...artifacts[key] };
        });
    if (stagedFiles.length > 0) {
        // Verify each private staged file before renaming it. Use one guest exec
        // for the whole batch and remove any staging paths left on refusal.
        const cleanup = `rm -f ${stagedFiles.map(file => q(file.path)).join(' ')}`;
        try {
            // The private paths are independent. Settle both writes before a
            // refusal can enter cleanup, so a sibling cannot recreate a staged file.
            const uploads = await Promise.allSettled(stagedFiles.map(async ({ path, bytes }) =>
                input.io.putFile({ path, bytes, signal: input.signal })));
            const failed = uploads.find(upload => upload.status === 'rejected');
            if (failed) throw failed.reason;
        } catch (error) {
            if (!input.signal?.aborted) await run(cleanup).catch(() => undefined);
            throw error;
        }
        const promotions = stagedFiles.map(({ name, path, sha256 }) =>
            `if [ "$(sha256_file ${q(path)})" != ${q(sha256)} ]; then echo ${q(name)}; exit 0; fi; `
            + `chmod 755 ${q(path)} && mv -f ${q(path)} ${q(`${directory}/${name}`)} || exit $?`);
        input.signal?.throwIfAborted();
        const promotion = await run(`( trap ${q(cleanup)} 0; ${REMOTE_SHA256_FILE_FUNCTION}; ${promotions.join('; ')}; trap - 0; echo promoted${stampCommand ? `; ${stampCommand}` : ''} )`);
        const verified = promotion.split('\n', 1)[0]?.trim();
        if (verified !== 'promoted') {
            const name = stagedFiles.find(file => file.name === verified)?.name;
            throw Object.assign(new Error(`The ${name ?? 'Session holder'} payload did not verify in the guest`), { code: 'session_holder_digest_mismatch' });
        }
        const promotedStamp = stampCommand ? readGuestHolderStamp(promotion, platform.home) : undefined;
        // A file kept from the inspection must still be the file whose digest
        // we verified before uploading its companion.
        stamp = promotedStamp && stamp?.identity === promotedStamp.identity
            && files.every(key => needsPromotion.includes(key) || stamp?.files[key] === promotedStamp.files[key])
            ? promotedStamp : undefined;
    }
    input.signal?.throwIfAborted();
    if (stamp && hasGuestHolderFileStamp(stamp.files.holder) && hasGuestHolderFileStamp(stamp.files.helper)) {
        input.retainVerification?.({ placement, version: input.version, stamp,
            holderDigest: artifacts.holder.sha256, helperDigest: artifacts.helper.sha256 });
    }
    return placement;
}
