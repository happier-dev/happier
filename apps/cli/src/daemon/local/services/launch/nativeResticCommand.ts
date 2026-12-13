import { recordFailureCause } from '@/diagnostics/recordFailureCause';
import { combineDeploymentBackupAttachmentsForHost } from '@/deployments/secrets/deploymentExecEnvPort';
import { posix, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { access, mkdir, realpath, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { isIP } from 'node:net';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { DeploymentExecEnvAttachmentV1, DeploymentExecEnvPortV1, ExecService } from '@happier-dev/plugin-sdk/exec';
import type { DeploymentSourceMaterializationV1 } from '@happier-dev/plugin-sdk';
import type { DeploymentImageV1 } from '@happier-dev/deployments/contracts/v1';
import type { StoragePathCapacityV1 } from '@happier-dev/protocol/storage/storageV1';
import { RESTIC_RUNTIME_V1, RESTIC_VOLUME_SOURCE_PATH_V1, RESTIC_VOLUME_STAGE_PATH_V1, type ResticRequestV1, type ResticAccessV1, type DeploymentBackupNativeResultV1 } from '@happier-dev/deployments';
import { authorizePluginExecLaunchForHost, type HostAuthorizedPluginExecLaunch } from '@/plugins/runtime/invocation/services/exec';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import type { ProjectNativeToolchainIo } from '@/workspaces/toolchain/prepareProjectNativeToolchain';
import { admitNativeServiceCommandForHost, executeAdmittedServiceCommand, type AdmittedServiceExecContextV1 } from './serviceCommand';
import { machineNativeEffectAdmission, type MachineNativeEffectContext, type MachineNativeEffectKey, type MachineNativeEffectOperation } from './machineNativeEffectAdmission';
import { createNativeComposeImageIdentity, normalizeNativeComposePlatform } from './nativeComposeImageIdentity';
import { readNativeComposeEngine } from './nativeComposeEngine';
import { readNativeComposeRegistryRateLimit } from './nativeComposeFailure';
import type { NativeComposeProjectRender } from './nativeComposeLifecycle';
import { nativeSqliteCommand, type NativeSqliteOperation } from './nativeSqliteCommand';
import { refuseNativeResticHostNetwork } from './nativeResticFailure';
import { canonicalAbsolutePathsEqual, isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';
import { findPhysicalAncestor } from '@/utils/path/physicalAncestorPath';

export type NativeResticCommandInput = Readonly<{
    render: Pick<NativeComposeProjectRender, 'engine' | 'platform' | 'projectName'>; context: MachineNativeEffectContext;
    runtimeImage: DeploymentImageV1;
    /** Absent for repository metadata/dump; volume names are native model keys. */
    selector?: Readonly<{ kind: 'volume'; sourceId: string; service: string; volume: string; consistency: 'stopDuringCopy' }>;
    signal?: AbortSignal;
}> & (Readonly<{ request: ResticRequestV1; destinationAttachment: DeploymentExecEnvAttachmentV1; archive?: never }>
    | Readonly<{ archive: Readonly<{ mode: 'list' | 'extract' }>; request?: never; destinationAttachment?: never }>
    | Readonly<{ sqlite: Readonly<{ operation: NativeSqliteOperation; service: string; path: string; reference: string }>;
        request?: never; destinationAttachment?: never; archive?: never }>
    | Readonly<{ file: Readonly<{ mode: 'read' | 'write'; name: 'backup' | 'restore' }>
        | Readonly<{ mode: 'exists'; service: string; path: string }>;
        request?: never; destinationAttachment?: never; archive?: never }>);
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const refuse = (): never => { throw new PluginError({ code: 'service_admission_unavailable',
    message: 'The admitted native restic operation is unavailable' }); };
// Docker --mount is CSV, not shell syntax. Quote the whole field, never a path fragment.
const csv = (value: string) => /[",\r\n]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value;

// The pinned Linux image keeps root access to application volumes. Settle only
// its selected repository back to the daemon, including partial failed writes.
// Positional operands preserve binary stdin/stdout and never become shell code.
const repairRepositoryOwnership = String.raw`owner=$1
repository=$2
shift 2
exec 3<&0
/entrypoint.sh "$@" <&3 3<&- &
restic_pid=$!
exec 3<&-
trap 'kill -TERM "$restic_pid" 2>/dev/null || :' TERM INT
wait "$restic_pid"
status=$?
if kill -0 "$restic_pid" 2>/dev/null; then
    wait "$restic_pid"
    status=$?
fi
if [ -z "$owner" ]; then
    printf '%s\n' '{"severity":"warning","code":"backup_repository_ownership_unavailable","reason":"host_identity_unknown"}' >&2
elif [ -d "$repository" ] && ! chown -Rh "$owner" "$repository"; then
    printf '%s\n' '{"severity":"warning","code":"backup_repository_ownership_failed"}' >&2
    [ "$status" -ne 0 ] || status=1
fi
exit "$status"`;

/** Third operation arm of the existing native owner; no public Docker argv or runner. */
export async function admitNativeResticCommand(input: NativeResticCommandInput, owner: Readonly<{
    source: Pick<DeploymentSourceMaterializationV1, 'rootPath' | 'environmentInstanceId'>; exec: ExecService; io: ProjectNativeToolchainIo;
    model: Record<string, unknown>; identity: ReturnType<typeof createNativeComposeImageIdentity>;
    assertCurrent(): Promise<void>;
    containerIds(): readonly string[];
    /** P41 created and proved this fresh, unreferenced operation volume. */
    targetVolume?: string;
    run(args: readonly string[]): Promise<Readonly<{ stdout: string }>>;
}>): Promise<AdmittedServiceExecContextV1> {
    return machineNativeEffectAdmission.runStage(input.context, async () => {
        const signal = input.signal ?? input.context.operation.signal;
        signal?.throwIfAborted();
        await owner.assertCurrent();
        const { runtimeImage, request, selector } = input;
        const index = RESTIC_RUNTIME_V1.image.split('@')[1];
        const platform = normalizeNativeComposePlatform(input.render.platform);
        const sqlite = 'sqlite' in input ? input.sqlite : undefined;
        const file = 'file' in input ? input.file : undefined;
        const reference = sqlite?.reference ?? runtimeImage.registryReference;
        if (!reference || !sqlite && (request && (request.runtime.image !== RESTIC_RUNTIME_V1.image || request.runtime.version !== RESTIC_RUNTIME_V1.version
            || request.runtime.repositoryVersion !== RESTIC_RUNTIME_V1.repositoryVersion)
            || runtimeImage.indexDigest !== index && runtimeImage.manifestDigest !== index
            || normalizeNativeComposePlatform(runtimeImage.platform) !== platform
            || !runtimeImage.registryReference) || normalizeNativeComposePlatform(runtimeImage.platform) !== platform) return refuse();
        // P45's request builder owns the fixed --repo pair. Loopback remote
        // endpoints need the selected Engine host's network namespace.
        let argv: readonly string[] = request?.argv ?? (input.archive?.mode === 'list' ? ['-tf', '-'] : ['-xf', '-', '-C', RESTIC_VOLUME_STAGE_PATH_V1]);
        if (input.archive?.mode === 'extract' && !owner.targetVolume) return refuse();
        const repository = request?.argv[1];
        const endpoint = repository && /^s3:https?:\/\//u.test(repository) ? repository.slice(3)
            : repository?.startsWith('sftp://') ? repository : undefined;
        const hostname = endpoint ? new URL(endpoint).hostname.replace(/^\[|\]$/gu, '') : undefined;
        const hostNetwork = hostname === 'localhost' || hostname === 'localhost.' || hostname === '::1'
            || hostname !== undefined && isIP(hostname) === 4 && hostname.startsWith('127.');
        // Desktop host networking is opt-in and not represented by Engine facts.
        // Do not silently assume it, or route private endpoints through a rewrite.
        if (hostNetwork && (input.render.engine.kind !== 'native' || !platform.startsWith('linux/'))) {
            return refuseNativeResticHostNetwork();
        }
        const mounts: string[] = [];
        const repositoryMount = request?.repositoryMount;
        let repositoryPath: string | undefined;
        if (repositoryMount) {
            if (repositoryMount.initialize) {
                // The helper runs as root. Keep the full local directory chain
                // accessible to the daemon's later mount and volume admission.
                await mkdir(repositoryMount.repositoryHostPath ?? repositoryMount.hostPath, { recursive: true, mode: 0o700 });
            }
            const directory = await findPhysicalAncestor(repositoryMount.hostPath);
            if (!directory || !(await stat(directory.physicalAncestor)).isDirectory()) return refuse();
            // The admitted root helper owns repository IO and can repair an
            // existing root-owned directory that this daemon cannot open yet.
            repositoryPath = `${directory.physicalAncestor}${directory.absentSuffix}`;
            mounts.push('--mount', ['type=bind', `source=${directory.physicalAncestor}`,
                `target=${repositoryMount.containerPath}`].map(csv).join(','));
            if (directory.absentSuffix) {
                // Read-only Test reports a missing repository without creating
                // its directory. Explicit init has prepared the exact path above.
                const suffix = relative(directory.physicalAncestor, repositoryPath).split(sep);
                argv = [argv[0]!, posix.join(repositoryMount.containerPath, ...suffix,
                    posix.relative(repositoryMount.containerPath, argv[1]!)), ...argv.slice(2)];
            }
        }
        if (owner.targetVolume) mounts.push('--mount', ['type=volume', `source=${owner.targetVolume}`,
            `target=${RESTIC_VOLUME_STAGE_PATH_V1}`, 'volume-nocopy'].map(csv).join(','));
        const live = sqlite ?? (file?.mode === 'exists' ? file : undefined);
        if (live) {
            if (!posix.isAbsolute(live.path)) return refuse();
            const path = posix.normalize(live.path);
            const definition = record(owner.model.services) ? owner.model.services[live.service] : undefined;
            const candidates = record(definition) && Array.isArray(definition.volumes) ? definition.volumes.filter(value => {
                if (!record(value) || typeof value.target !== 'string') return false;
                const relative = posix.relative(value.target, path);
                return relative !== '..' && !relative.startsWith('../') && !posix.isAbsolute(relative);
            }).sort((left, right) => String(right.target).length - String(left.target).length) : [];
            const mount = candidates[0];
            if (!record(mount) || typeof mount.target !== 'string' || typeof mount.source !== 'string'
                || mount.type !== 'volume' && mount.type !== 'bind') return refuse();
            const ids = owner.containerIds();
            if (!ids.length) return refuse();
            const rows: unknown = JSON.parse((await owner.run(['inspect', '--type', 'container', ...ids])).stdout);
            if (!Array.isArray(rows) || rows.length !== ids.length) return refuse();
            const services = rows.map(row => {
                if (!record(row) || !ids.includes(String(row.Id)) || !record(row.Config) || !record(row.Config.Labels)
                    || row.Config.Labels['com.docker.compose.project'] !== input.render.projectName
                    || !Array.isArray(row.Mounts) || !record(row.State)) return refuse();
                return { service: row.Config.Labels['com.docker.compose.service'], state: row.State.Status, mounts: row.Mounts };
            });
            const selected = services.find(row => row.service === live.service);
            const actual = selected?.mounts.find(value => record(value) && value.Destination === mount.target && value.Type === mount.type);
            if (!record(actual) || typeof actual.Source !== 'string') return refuse();
            const volume = mount.type === 'volume' && record(owner.model.volumes) ? owner.model.volumes[mount.source] : undefined;
            if (mount.type === 'volume' && (!record(volume) || actual.Name !== volume.name)
                || mount.type === 'bind' && actual.Source !== mount.source) return refuse();
            const helperPath = posix.join(RESTIC_VOLUME_SOURCE_PATH_V1, posix.relative(mount.target, path));
            const command = sqlite ? nativeSqliteCommand(sqlite.operation, helperPath) : undefined;
            const writesDatabase = command?.sourceAccess === 'writeDatabase';
            if (writesDatabase && services.some(row => row.state !== 'exited' && row.state !== 'dead'
                && row.mounts.some(value => record(value) && value.Type === actual.Type && value.Source === actual.Source && value.RW !== false))) return refuse();
            // SQLite opens the database read-only but may need to create WAL sidecars after the last writer closes.
            const writableMount = writesDatabase || (command?.sourceAccess === 'walSidecars' && actual.RW === true);
            mounts.push('--mount', ['type='+mount.type, `source=${mount.type === 'volume' ? String(actual.Name) : actual.Source}`,
                `target=${RESTIC_VOLUME_SOURCE_PATH_V1}`, ...(writableMount ? [] : ['readonly']),
                ...(mount.type === 'volume' ? ['volume-nocopy'] : [])].map(csv).join(','));
            argv = command?.argv ?? (file?.mode === 'exists' ? ['test', '-e', helperPath] : ['-e', helperPath]);
        }
        if (file && file.mode !== 'exists') {
            if (!owner.targetVolume) return refuse();
            const path = `${RESTIC_VOLUME_STAGE_PATH_V1}/${file.name}.sqlite`;
            argv = file.mode === 'read' ? [path] : [`of=${path}`];
        }
        if (selector) {
            const definition = record(owner.model.services) ? owner.model.services[selector.service] : undefined;
            const mount = record(definition) && Array.isArray(definition.volumes) ? definition.volumes.find(
                value => record(value) && value.type === 'volume' && value.source === selector.volume) : undefined;
            const volume = record(owner.model.volumes) ? owner.model.volumes[selector.volume] : undefined;
            if (!record(mount) || typeof mount.target !== 'string' || !record(volume) || typeof volume.name !== 'string'
                || selector.consistency !== 'stopDuringCopy') return refuse();
            const ids = owner.containerIds();
            if (!ids.length) return refuse();
            const rows: unknown = JSON.parse((await owner.run(['inspect', '--type', 'container', ...ids])).stdout);
            if (!Array.isArray(rows) || rows.length !== ids.length) return refuse();
            const witnessed = rows.map((row: unknown) => {
                if (!record(row) || !ids.includes(String(row.Id)) || !record(row.Config) || !record(row.Config.Labels)
                    || row.Config.Labels['com.docker.compose.project'] !== input.render.projectName) return refuse();
                const mounts: readonly unknown[] = Array.isArray(row.Mounts) ? row.Mounts : [];
                return { service: row.Config.Labels['com.docker.compose.service'],
                    status: record(row.State) ? row.State.Status : undefined, mounts };
            });
            const mounted = witnessed.filter(row => row.mounts.some(
                value => record(value) && value.Type === 'volume' && value.Name === volume.name));
            if (!mounted.some(row => row.service === selector.service)
                || mounted.some(row => row.status !== 'exited' && row.status !== 'dead' && row.mounts.some(
                    value => record(value) && value.Type === 'volume' && value.Name === volume.name && value.RW !== false))) return refuse();
            if (repositoryPath) {
                // The bind may expose an existing base so restic init can create
                // the repository. Recursion concerns the final repository only.
                const repositoryHostPath = request?.repositoryMount?.repositoryHostPath;
                const repositorySourcePath = repositoryHostPath !== undefined ? await realpath(repositoryHostPath) : repositoryPath;
                for (const row of mounted) for (const value of row.mounts) {
                    if (!record(value) || value.Type !== 'volume' || value.Name !== volume.name) continue;
                    if (typeof value.Source !== 'string' || canonicalAbsolutePathsEqual(repositorySourcePath, value.Source)
                        || isCanonicalAbsolutePathInsideRoot(value.Source, repositorySourcePath)
                        || isCanonicalAbsolutePathInsideRoot(repositorySourcePath, value.Source)) return refuse();
                }
            }
            mounts.push('--mount', ['type=volume', `source=${volume.name}`, `target=${RESTIC_VOLUME_SOURCE_PATH_V1}`, 'readonly', 'volume-nocopy'].map(csv).join(','));
        }
        for (const file of request?.credentialFiles ?? []) {
            if (file.readOnly !== true) return refuse();
            const path = await realpath(file.hostPath);
            await access(path, constants.R_OK);
            mounts.push('--mount', ['type=bind', `source=${path}`, `target=${file.containerPath}`, 'readonly'].map(csv).join(','));
        }
        if (request && !request.credentialFiles.some(file => file.containerPath === request.passwordFilePath)) return refuse();
        await owner.identity.prove(reference, runtimeImage);
        const name = `happier-op-${createHash('sha256').update(JSON.stringify([
            owner.source.environmentInstanceId, input.context.operation.operationId, argv])).digest('hex')}`;
        const repairOwnership = request?.writesRepository === true && repositoryMount !== undefined;
        const uid = process.getuid?.();
        const gid = process.getgid?.();
        // This process is the executing Machine's daemon, including SSH hosts.
        // Windows/unknown identities warn and skip; never substitute a default.
        const repositoryOwner = uid !== undefined && gid !== undefined ? `${uid}:${gid}` : '';
        const createArgs = ['create', '--interactive', '--pull', 'never', '--name', name,
            '--label', `happier.operation=${name}`, ...(hostNetwork ? ['--network', 'host'] : []),
            ...(repairOwnership ? ['--entrypoint', '/bin/sh'] : []),
            ...(!request ? ['--read-only', '--network', 'none', ...(!sqlite ? ['--entrypoint', input.archive ? '/bin/tar' : file?.mode === 'read' ? '/bin/cat' : file?.mode === 'write' ? '/bin/dd' : file?.mode === 'exists' ? '/bin/busybox' : undefined].filter((value): value is string => value !== undefined) : [])] : []), ...mounts,
            ...(request ? ['--env', `RESTIC_PASSWORD_FILE=${request.passwordFilePath}`,
                ...request.environmentVariableNames.flatMap(value => ['--env', value])] : []), reference,
            ...(repairOwnership ? ['-c', repairRepositoryOwnership, 'happier-restic-repository', repositoryOwner, argv[1]!] : []), ...argv];
        const tool = await owner.exec.systemTools.resolve({ toolId: 'docker', purpose: 'deployment-native-compose',
            cwd: owner.source.rootPath, ...(signal ? { signal } : {}) });
        let createLaunch: HostAuthorizedPluginExecLaunch | undefined;
        let startLaunch: HostAuthorizedPluginExecLaunch | undefined;
        let nativeId: string | undefined;
        let constructorDispatched = false;
        let construction: Promise<string> | undefined;
        let releasing: Promise<void> | undefined;
        let released = false;
        const native = (args: readonly string[], signal?: AbortSignal) => {
            const launch = createLaunch ?? refuse();
            const prefix = launch.nativeExecutablePrefix ?? launch.args.slice(0, launch.args.length - createArgs.length);
            return owner.io.run({ command: launch.command, args: [...prefix, ...args], cwd: launch.cwd!,
                env: launch.env, ...(signal ? { signal } : {}) });
        };
        const construct = () => construction ??= (async () => {
            signal?.throwIfAborted();
            const authorized = await authorizePluginExecLaunchForHost(owner.exec, { executable: tool.executable, args: createArgs,
                cwd: owner.source.rootPath, deploymentEnv: input.destinationAttachment }, { agentIsolation: null, signal });
            if (!request && !authorized.secretRedactionLease) {
                // This fixed helper receives no service or destination secrets.
                // Keep the ordinary output pipeline and its finite lease lifetime.
                const redaction = createProviderRedactionLease({ values: [] });
                createLaunch = { ...authorized, secretRedactionLease: redaction,
                    async release() {
                        try { await authorized.release(); } finally { redaction.close(); }
                    } };
            } else createLaunch = authorized;
            await createLaunch.recheckInputs?.();
            signal?.throwIfAborted();
            constructorDispatched = true;
            // O-DEPLOY R2-F1: cancellation joins this finite constructor. Killing
            // its client before the Engine returns an id cannot prove absence.
            const result = await owner.io.run({ command: createLaunch.command, args: createLaunch.args,
                cwd: createLaunch.cwd!, env: createLaunch.env, ...(createLaunch.stdin ? { stdin: createLaunch.stdin } : {}) });
            if (result.exitCode !== 0 || !/^[a-f0-9]{64}$/u.test(result.stdout.trim())) return refuse();
            nativeId = result.stdout.trim();
            return nativeId;
        })();
        const read = async (signal?: AbortSignal) => {
            if (!nativeId) return refuse(); // Never infer absence from an outstanding/unknown constructor.
            const listed = await native(['ps', '--all', '--no-trunc', '--filter', `id=${nativeId}`, '--format', '{{.ID}}'], signal);
            if (listed.exitCode !== 0) return refuse();
            const ids = listed.stdout.trim().split('\n').filter(Boolean);
            if (!ids.length) return [];
            if (ids.length !== 1 || ids[0] !== nativeId) return refuse();
            const inspected = await native(['inspect', '--type', 'container', ...ids], signal);
            if (inspected.exitCode !== 0) return refuse();
            const rows: unknown = JSON.parse(inspected.stdout);
            if (!Array.isArray(rows) || rows.length !== ids.length || rows.some(row => !record(row)
                || !ids.includes(String(row.Id)) || row.Name !== `/${name}` || !record(row.State))) return refuse();
            return rows as (Record<string, unknown> & { Id: string; State: Record<string, unknown> })[];
        };
        const remove = async () => {
            const rows = await read();
            if (rows.some(row => !['created', 'exited', 'dead'].includes(String(row.State.Status)))) return refuse();
            if (rows.length && (await native(['container', 'rm', nativeId!])).exitCode !== 0) return refuse();
        };
        const stopNative = async () => {
            if (!construction) return;
            await construction;
            const rows = await read();
            if (rows.some(row => !['created', 'exited', 'dead'].includes(String(row.State.Status)))
                && (await native(['container', 'stop', nativeId!])).exitCode !== 0) return refuse();
            await remove();
        };
        const release = (): Promise<void> => {
            if (released) return Promise.resolve();
            if (releasing) return releasing;
            const work = (async () => {
                if (construction) { await construction; await remove(); }
                try { await startLaunch?.release(); } finally { await createLaunch?.release(); }
                released = true;
            })();
            releasing = work;
            // A fresh native reconciliation may join cleanup after a failed
            // removal; this is not a retry loop or replay of create/start.
            void work.catch(() => { if (releasing === work) releasing = undefined; });
            return work;
        };
        const observeNativeSettlement = async (signal?: AbortSignal) => {
            if (!construction) return true;
            if (!nativeId) return false;
            try { return (await read(signal)).every(row => ['created', 'exited', 'dead'].includes(String(row.State.Status))); }
            catch (error) { recordFailureCause(error, 'service.restic.settlement'); return false; }
        };
        return admitNativeServiceCommandForHost({ context: input.context, ...(signal ? { signal } : {}),
            // P45's builder places --json after its fixed --repo pair for
            // metadata; dump alone deliberately selects raw stdout instead.
            ...(!sqlite && (!request || request.argv[2] !== '--json') ? { rawStdout: true } : {}),
            assertCurrent: owner.assertCurrent, stopNative, observeNativeSettlement,
            async launch() {
                try {
                    const id = await construct();
                    signal?.throwIfAborted();
                    startLaunch = await authorizePluginExecLaunchForHost(owner.exec, { executable: tool.executable,
                        args: ['start', '--attach', '--interactive', id], cwd: owner.source.rootPath }, { agentIsolation: null, signal });
                    const created = createLaunch!;
                    if (startLaunch.secretRedactionLease) created.secretRedactionLease?.add(startLaunch.secretRedactionLease.values());
                    return { ...startLaunch, ...(request?.stdin ? { stdin: request.stdin } : {}), secretRedactionLease: created.secretRedactionLease,
                        async recheckInputs() { await startLaunch!.recheckInputs?.(); await created.recheckInputs?.(); }, release };
                } catch (error) {
                    if (nativeId) {
                        try { await stopNative(); await release(); }
                        catch (cleanupError) {
                            recordFailureCause(cleanupError, 'service.restic.cleanup');
                            machineNativeEffectAdmission.markUnsettled(input.context, { releaseAfterNativeSettlement: release, observeNativeSettlement });
                        }
                    } else if (constructorDispatched) {
                        // A failed constructor ACK has no settled id. Retain the
                        // original custody, never a successful absent-name probe.
                        machineNativeEffectAdmission.markUnsettled(input.context, { releaseAfterNativeSettlement: release, observeNativeSettlement });
                    } else {
                        await createLaunch?.release();
                        // The backup job owns the retained preparation. A failed
                        // command retires only its own P42 child loan.
                    }
                    throw error;
                }
            },
        });
    });
}

export type NativeBackupRepositoryForHostInput = Readonly<{
    cwd: string;
    directory: string;
    environmentInstanceId: string;
    projectName: string;
    /** Optional override (e.g. `[]` for read-only inventory so backup/deploy can run concurrently while allNative still serializes). */
    keys?: readonly MachineNativeEffectKey[];
    operation: MachineNativeEffectOperation & Readonly<{ signal: AbortSignal }>;
    runtime: Readonly<{ exec: ExecService; nativeIo: ProjectNativeToolchainIo; settleNative(): Promise<void> }>;
    prepareSuccessorDestination?: NativeBackupRepositoryForHostInput['prepareDestination'];
    prepareDestination(signal: AbortSignal): Promise<Readonly<{
        execEnv: DeploymentExecEnvPortV1;
        readAccess(): ResticAccessV1;
        release?(): void | Promise<void>;
        capacity?: StoragePathCapacityV1;
    }>>;
}>;

/** Repository setup needs its admitted Environment/Engine, not a deployed Compose
 * generation. The pinned image, process supervision and P42 loans remain owned
 * by the same native restic command used for deployed backups and restores. */
export async function withNativeBackupRepositoryForHost<T>(input: NativeBackupRepositoryForHostInput,
    effect: (native: Readonly<{ access: ResticAccessV1; successorAccess?: ResticAccessV1; signal: AbortSignal; capacity?: StoragePathCapacityV1;
        execute(request: ResticRequestV1): Promise<DeploymentBackupNativeResultV1> }>) => Promise<T>): Promise<T> {
    const { exec, nativeIo } = input.runtime;
    const tool = await exec.systemTools.resolve({ toolId: 'docker', purpose: 'deployment-native-compose',
        cwd: input.cwd, signal: input.operation.signal });
    const run = async (args: readonly string[], signal = input.operation.signal) => {
        const launch = await authorizePluginExecLaunchForHost(exec,
            { executable: tool.executable, args, cwd: input.cwd }, { agentIsolation: null, signal });
        try {
            return await nativeIo.run({ command: launch.command, args: launch.args, cwd: launch.cwd!,
                env: launch.env, ...(launch.stdin ? { stdin: launch.stdin } : {}), signal });
        } finally { await launch.release(); }
    };
    const [engine, versionResult] = await Promise.all([
        readNativeComposeEngine({ io: { run: request => run(request.args, request.signal) },
            command: 'docker', prefix: [], cwd: input.cwd, env: {}, signal: input.operation.signal }),
        run(['version', '--format', '{{.Server.Os}}/{{.Server.Arch}}']),
    ]);
    const platform = normalizeNativeComposePlatform(versionResult.stdout.trim());
    const identity = createNativeComposeImageIdentity({ run, directory: async () => input.directory });
    return machineNativeEffectAdmission.run({ operation: input.operation,
        keys: input.keys ?? [{ kind: 'composeProject', dockerEndpoint: engine.id, projectName: input.projectName }],
        settleNative: input.runtime.settleNative }, async context => {
        const signal = context.operation.signal!;
        const [runtimeImageOutcome, destinationOutcome] = await Promise.allSettled([
            machineNativeEffectAdmission.runStage(context, async () => {
                const [image] = await identity.resolveVariants({ service: 'restic', reference: RESTIC_RUNTIME_V1.image,
                    platforms: [platform] }, { signal });
                if (!image?.registryReference) return refuse();
                await identity.acquire(image, { references: [image.registryReference], purpose: 'operationRuntime',
                    authority: { context }, pull: async (_registry, reference) => {
                        const result = await run(['pull', '--platform', image.platform, reference], signal);
                        if (result.exitCode !== 0) {
                            const failureCause = readNativeComposeRegistryRateLimit(reference, `${result.stdout}\n${result.stderr ?? ''}`);
                            if (failureCause) throw new PluginError({ code: 'native_failed',
                                message: 'The registry is limiting image pulls', failureCause });
                            return refuse();
                        }
                    } });
                return image;
            }),
            input.prepareDestination(signal),
        ]);
        if (runtimeImageOutcome.status === 'rejected') {
            if (destinationOutcome.status === 'fulfilled') await destinationOutcome.value.release?.();
            throw runtimeImageOutcome.reason;
        }
        if (destinationOutcome.status === 'rejected') throw destinationOutcome.reason;
        const runtimeImage = runtimeImageOutcome.value;
        const destination = destinationOutcome.value;
        let successor: Awaited<ReturnType<NativeBackupRepositoryForHostInput['prepareDestination']>> | undefined;
        let successorAttachment: DeploymentExecEnvAttachmentV1 | undefined;
        let attachment: DeploymentExecEnvAttachmentV1 | undefined;
        try {
            attachment = await destination.execEnv.prepare({ backupDestination: { configKey: 'destination' } }, { signal });
            let destinationAttachment = attachment;
            let access = destination.readAccess();
            let successorAccess: ResticAccessV1 | undefined;
            if (input.prepareSuccessorDestination) {
                successor = await input.prepareSuccessorDestination(signal);
                successorAttachment = await successor.execEnv.prepare({ backupDestination: { configKey: 'destination' } }, { signal });
                const next = successor.readAccess();
                const password = next.credentialFiles.find(file => file.containerPath === next.passwordFilePath);
                if (!password) return refuse();
                const newPassword = { ...password, containerPath: '/run/happier/backup/new-repository-password' };
                access = { ...access, credentialFiles: [...access.credentialFiles, newPassword] };
                successorAccess = { ...access, passwordFilePath: newPassword.containerPath };
                destinationAttachment = combineDeploymentBackupAttachmentsForHost(attachment, successorAttachment);
            }
            return await effect({ access, ...(successorAccess ? { successorAccess } : {}), signal, ...(destination.capacity ? { capacity: destination.capacity } : {}),
                execute: request => machineNativeEffectAdmission.runStage(context, async () =>
                    executeAdmittedServiceCommand(await admitNativeResticCommand({
                        render: { engine, platform, projectName: input.projectName }, context, runtimeImage,
                        request, destinationAttachment, signal }, {
                        source: { rootPath: input.cwd, environmentInstanceId: input.environmentInstanceId },
                        exec, io: nativeIo, model: {}, identity, containerIds: () => [], run,
                        async assertCurrent() { signal.throwIfAborted(); },
                    }))),
            });
        } finally {
            try { await input.runtime.settleNative(); }
            finally {
                try { attachment?.dispose(); } finally {
                    try { successorAttachment?.dispose(); } finally {
                        try { await successor?.release?.(); } finally { await destination.release?.(); }
                    }
                }
            }
        }
    });
}
