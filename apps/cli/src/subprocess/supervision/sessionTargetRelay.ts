import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { posix } from 'node:path';
import type { Duplex } from 'node:stream';

import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';
import { safeBashSingleQuote } from '@happier-dev/cli-common/ssh';

import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { projectGitIdentityToTarget } from '@/scm/gitTurnIdentity';
import { createOwnerOnlyLocalEndpoint } from '@/utils/ipc/ownerOnlyLocalEndpoint';
import { getPathRemainderWithinBase, resolveSessionHandoffWorkspaceSessionPath } from '@/session/handoff/paths/sessionHandoffPathNormalization';

import { observeLocalIpcPeerIdentity, resolveProcessCustodyPeerIdentityExecutable, type ProcessCustodyPeerIdentity } from './processCustody';
import type { SessionHolderTarget } from './sessionHolder';
import { prepareSessionTargetLaunchFiles, readSessionTargetRuntimeHome } from './sessionTargetLaunchFiles';

/**
 * The daemon→runner relay for a Session placed in a target (no daemon inside
 * the target). The daemon holds the target's managed custody and the Session
 * authority; the runner holds none. The runner reaches the target's two
 * provider operations only through this owner-only local socket, which the
 * daemon serves for the Session's lifetime:
 * - `exec`: one finite guest command, one JSON reply line, then the socket ends;
 * - `channel`: a live byte channel (the provider's `stream` role) piped both ways.
 * Each connection starts with one JSON request line. Same-OS-user processes are
 * trusted (the existing local model); the socket lives in the private holder
 * directory and is removed when the Session ends.
 */
export type SessionTargetOperations = Readonly<{
    exec(command: string, signal: AbortSignal): Promise<Readonly<{ status: number; stdout: string; stderr: string }>>;
    openChannel(argv: readonly string[], signal: AbortSignal): Duplex;
}>;

/**
 * Target-native launch facts from the daemon's launch step. Nothing of this
 * Machine's launch crosses except through them: the Agent CLI the step placed
 * in the target (host command → target path), the Agent environment rewritten
 * into the target (its delivered credential home), and the workspace root.
 */
export type SessionTargetLaunch = Readonly<{
    /** The existing Session-private guest directory, removed by Session cleanup. */
    runtimeHome?: string;
    executables: Readonly<Record<string, string>>;
    env: Readonly<Record<string, string>>;
    /** Names admitted by the Provider/materializer owner; values stay in the runner's launch environment. */
    providerEnvironmentKeys?: readonly string[];
    workspace?: Readonly<{ hostRoot: string; targetRoot: string }>;
    /** Held shared by every Agent of the Session for its life: marks its delivered files live. */
    lockPath?: string;
    /** Digest-verified target custody helper; older issued Linux launches used external `flock`. */
    lockExecutable?: string;
}>;

export type ControllerSessionWorkspace = Readonly<{
    rootPath: string;
    toolPolicy: Readonly<{ allowedTools: readonly string[]; unlistedTools: 'deny' }>;
}>;

export function sessionTargetWorkspaceHolderArgs(holderPath: string, rootPath: string): readonly string[] {
    return [holderPath, 'workspace', '--root', rootPath];
}

/** What a target Session's runner needs to place its Agents (the runner env carries it). */
export type SessionTargetPlacement = Readonly<{
    id: string;
    holderPath: string;
    socketDirectory: string;
    relaySocketPath: string;
    /** The primary Agent's holder socket, chosen by the daemon so its Files/Git client can reach that holder. */
    primarySocketPath?: string;
    /** The digest-checked custody helper in the target: the runner's workspace operations run through it. */
    helperPath?: string;
    launch?: SessionTargetLaunch;
    controllerWorkspace?: ControllerSessionWorkspace;
}>;

function targetLaunchError(code: string, message: string): Error {
    return Object.assign(new Error(message), { code });
}

type SessionTargetWorkspace = NonNullable<SessionTargetLaunch['workspace']>;

/**
 * The one mapping between a placed Session's two names for its workspace
 * (decided once at admission by the launch step): this Machine's Session path
 * (`hostRoot`, which host machinery such as Exec admission and path policy
 * speaks) and the same workspace inside the target (`targetRoot`, the only
 * path the Agent may see: protocol cwd/workspaceRoot, launch cwd).
 */
export function toSessionTargetPath(workspace: SessionTargetWorkspace | undefined, hostPath: string): string {
    const rest = workspace ? getPathRemainderWithinBase(hostPath, workspace.hostRoot) : null;
    if (rest === null) {
        throw targetLaunchError('workspace_root_unsafe', 'The Agent working directory is outside the Session target workspace');
    }
    try { return resolveSessionHandoffWorkspaceSessionPath({ targetRoot: workspace!.targetRoot, sessionRelativeCwd: rest }); }
    catch { throw targetLaunchError('workspace_root_unsafe', 'The Agent working directory is outside the Session target workspace'); }
}

/** The inverse of `toSessionTargetPath`; `null` when `targetPath` is not under the target workspace. */
function toSessionHostPath(workspace: SessionTargetWorkspace, targetPath: string): string | null {
    const rest = getPathRemainderWithinBase(targetPath, workspace.targetRoot);
    if (rest === null) return null;
    try { return resolveSessionHandoffWorkspaceSessionPath({ targetRoot: workspace.hostRoot, sessionRelativeCwd: rest }); }
    catch { return null; }
}

function readPlacedSessionWorkspace(): SessionTargetWorkspace | null {
    return readSessionTargetPlacement(sessionProcessEnvironment())?.launch?.workspace ?? null;
}

/**
 * The Agent-facing path of a Session path: in a placed Session the target path
 * (e.g. `/workspace/sub`), otherwise the path itself. Every value the Agent
 * receives as its workspace (open request cwd, control contexts) goes through here.
 */
export function resolveSessionAgentPath(hostPath: string): string {
    const workspace = readPlacedSessionWorkspace();
    return workspace ? toSessionTargetPath(workspace, hostPath) : hostPath;
}

/** A placed Session's skill delivery the Agent can read: the target names of its paths, or none. */
type SessionAgentSkillDelivery = Readonly<{
    pluginRoot: string;
    skillsRoot: string;
    items: readonly Readonly<{ name: string; skillId: string; digest: string; directory: string }>[];
    nativeDisables: readonly Readonly<{ name: string; path: string }>[];
}>;

/**
 * The Agent-facing form of a skill delivery (open request `skills`). Its folders are
 * materialized on this Machine; in a placed Session only paths inside the Session
 * workspace exist in the target (under their target names). A delivery whose root is
 * elsewhere is withheld (`undefined`): the Agent would read paths that do not exist there.
 */
export function resolveSessionAgentSkills<T extends SessionAgentSkillDelivery>(skills: T | undefined): T | undefined {
    const workspace = readPlacedSessionWorkspace();
    if (!skills || !workspace) return skills;
    const map = (path: string) => { try { return toSessionTargetPath(workspace, path); } catch { return null; } };
    const pluginRoot = map(skills.pluginRoot);
    const skillsRoot = map(skills.skillsRoot);
    const items = skills.items.map(item => ({ ...item, directory: map(item.directory) }));
    const nativeDisables = skills.nativeDisables.map(entry => ({ ...entry, path: map(entry.path) }));
    if (pluginRoot === null || skillsRoot === null || items.some(item => item.directory === null)
        || nativeDisables.some(entry => entry.path === null)) return undefined;
    return { ...skills, pluginRoot, skillsRoot, items, nativeDisables } as T;
}

/**
 * The host name of an Agent-facing working directory, for this Machine's Exec
 * admission (which resolves and authorizes paths on this Machine): a target
 * path under the placed workspace becomes its Session path; the holder launch
 * maps it back (`prepareTargetAgentLaunch`). Anything else is returned as is.
 */
export function resolveSessionHostCwd(cwd: string): string {
    const workspace = readPlacedSessionWorkspace();
    return workspace ? toSessionHostPath(workspace, cwd) ?? cwd : cwd;
}

/**
 * The Session MCP context file an Agent's relay (`holder mcp-relay`) reads. This
 * Machine's endpoint is a local socket nothing in a target can reach, so a placed
 * Session's Agents are named none: each relay uses the context of the holder it
 * runs under in the target (`serve --session-mcp`, found among its ancestors),
 * which admits only that holder's Agent tree and carries the connection on its
 * client channel to this runner (`sessionHolder.ts`, `M` stream). The primary
 * and every other held Agent (execution runs) reach the Session's MCP alike.
 */
export function resolveSessionAgentMcpContextFile(hostContextFile: string | undefined): string | undefined {
    return readSessionTargetPlacement(sessionProcessEnvironment()) ? undefined : hostContextFile;
}

/**
 * Admission invariant for the mapping above: the two roots are equal or
 * disjoint, so a path names one side only (a host root inside the target root,
 * or the reverse, would make `/workspace/a/x` both a host and a target path).
 */
export function assertSessionTargetWorkspaceUnambiguous(workspace: SessionTargetWorkspace): void {
    const host = workspace.hostRoot;
    const nested = (outer: string, inner: string) => { const rest = getPathRemainderWithinBase(inner, outer); return rest !== null && rest !== ''; };
    if (nested(host, workspace.targetRoot) || nested(workspace.targetRoot, host)) {
        throw targetLaunchError('workspace_root_unsafe', 'The Session path and the target workspace root must be equal or disjoint');
    }
}

/** Maps one Agent launch on this Machine to its launch in the target; refuses anything not placed there. */
export function prepareTargetAgentLaunch(launch: SessionTargetLaunch | undefined,
    request: Parameters<NonNullable<SessionHolderTarget['prepareLaunch']>>[0],
    environmentProjection?: Readonly<Record<string, string>>): Readonly<{ command: string; args: readonly string[]; cwd?: string; env: Readonly<NodeJS.ProcessEnv> }> {
    const command = launch?.executables[request.command];
    if (!command) throw targetLaunchError('agent_cli_target_unavailable', 'This Agent CLI was not placed in the Session target');
    const hostCwd = request.cwd === undefined ? undefined
        : launch?.workspace ? toSessionHostPath(launch.workspace, request.cwd) ?? request.cwd : request.cwd;
    const cwd = hostCwd === undefined ? launch?.workspace?.targetRoot : toSessionTargetPath(launch?.workspace, hostCwd);
    const locked = launch?.lockPath ? launch.lockExecutable
        ? { command: launch.lockExecutable, args: ['file-lock', '-s', launch.lockPath, '--', command, ...request.args] }
        : { command: 'flock', args: ['-s', launch.lockPath, command, ...request.args] } : { command, args: request.args };
    // This owner admits target environment keys. Required-file projection can
    // rewrite their paths, but cannot promote any host-only entry.
    const env: NodeJS.ProcessEnv = { ...launch?.env, ...projectGitIdentityToTarget(request.env ?? {}, sessionTargetGitTurnFile(launch)) };
    for (const key of [...(launch?.providerEnvironmentKeys ?? []), ...(request.providerEnvironmentKeys ?? [])]) {
        env[key] = request.env?.[key];
    }
    return { ...locked,
        ...(cwd !== undefined ? { cwd } : {}), env: environmentProjection
            ? Object.fromEntries(Object.keys(env).map(key => [key, environmentProjection[key] ?? env[key]])) : env };
}

/** Where the Agent's Git reads whose turn it is; in the Session's own directory there, which ends with the Session. */
function sessionTargetGitTurnFile(launch: SessionTargetLaunch | undefined): string | undefined {
    const runtimeHome = readSessionTargetRuntimeHome(launch);
    return runtimeHome && posix.join(runtimeHome, 'git-turn.gitconfig');
}

/**
 * Carries the turn file this Machine's daemon wrote for an admitted turn to the Agent's target, when it changed.
 * One write at a time, so that an older name never lands on a newer one; a caller stops waiting with its own signal.
 */
export function createSessionTargetGitTurn(placement: SessionTargetPlacement, hostFile: string): (signal?: AbortSignal) => Promise<void> {
    const file = sessionTargetGitTurnFile(placement.launch);
    let published: string | undefined;
    let last = Promise.resolve();
    const publish = async (signal?: AbortSignal) => {
        if (!file) return;
        const content = await readFile(hostFile, 'utf8').catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return '';
            throw error;
        });
        signal?.throwIfAborted();
        if (content === published) return;
        published = undefined;
        const q = safeBashSingleQuote;
        const { status } = await connectSessionTarget(placement)
            .exec(`umask 077; printf %s ${q(content)} > ${q(`${file}.next`)} && mv -f ${q(`${file}.next`)} ${q(file)}`);
        if (status !== 0) throw targetLaunchError('session_target_unavailable', 'The Session target could not take the name for commits');
        published = content;
    };
    return signal => {
        const write = last.then(() => publish(signal));
        last = write.catch(() => {});
        return raceWithAbort(write, signal);
    };
}

export const SESSION_TARGET_PLACEMENT_ENV_KEY = 'HAPPIER_SESSION_TARGET_PLACEMENT';

type RelayRequest = Readonly<{ op: 'exec'; command: string }> | Readonly<{ op: 'channel'; argv: readonly string[] }>;

/**
 * A request becomes one provider command line (exec) or argv (channel) in the
 * guest, which Linux bounds by ARG_MAX (2 MiB by default): a longer request
 * could never run, so the relay stops reading it there.
 */
const RELAY_REQUEST_MAX_BYTES = 2 * 1024 * 1024;

function readRequest(socket: Socket): Promise<Readonly<{ request: RelayRequest; rest: Buffer }>> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let bufferedBytes = 0;
        const cleanup = () => {
            socket.off('data', onData);
            socket.off('error', onError);
            socket.off('end', onEnd);
            chunks.length = 0;
        };
        const onError = (error: Error) => { cleanup(); reject(error); };
        const onEnd = () => { cleanup(); reject(new Error('Session target relay request ended early')); };
        const onData = (chunk: Buffer) => {
            const newlineInChunk = chunk.indexOf(0x0a);
            if (newlineInChunk < 0) {
                bufferedBytes += chunk.byteLength;
                if (bufferedBytes > RELAY_REQUEST_MAX_BYTES) {
                    cleanup();
                    reject(new Error('Session target relay request too large'));
                    return;
                }
                if (chunk.byteLength > 0) chunks.push(chunk);
                return;
            }
            const lineBytes = bufferedBytes + newlineInChunk;
            if (lineBytes > RELAY_REQUEST_MAX_BYTES) {
                cleanup();
                reject(new Error('Session target relay request too large'));
                return;
            }
            const line = chunks.length === 0
                ? chunk.subarray(0, newlineInChunk)
                : (newlineInChunk > 0 && chunks.push(chunk.subarray(0, newlineInChunk)), Buffer.concat(chunks, lineBytes));
            const rest = chunk.subarray(newlineInChunk + 1);
            cleanup();
            socket.pause();
            try {
                const parsed: unknown = JSON.parse(line.toString('utf8'));
                const request = parsed as RelayRequest;
                const valid = request && typeof request === 'object'
                    && (request.op === 'exec' && typeof request.command === 'string'
                        || request.op === 'channel' && Array.isArray(request.argv) && request.argv.length > 0
                            && request.argv.every(part => typeof part === 'string'));
                if (!valid) throw new Error('Invalid Session target relay request');
                resolve({ request, rest });
            } catch (error) { reject(error); }
        };
        socket.on('data', onData);
        socket.once('error', onError);
        socket.once('end', onEnd);
    });
}

/**
 * Serves the relay until `lifetime` aborts (the tracked Session ended): the
 * socket is closed and removed, and every running exec/channel is aborted.
 */
export async function serveSessionTargetRelay(input: Readonly<{
    operations: SessionTargetOperations;
    /** A local Agent receives only the admitted guest holder channel over this relay. */
    workspaceOnly?: Readonly<{ holderPath: string; rootPath: string }>;
    lifetime: AbortSignal;
    /** A path in a private (0700) directory; on Windows mapped to an owner-only named pipe. */
    socketPath: string;
    /** The previous daemon may have ended without unlinking this issued address. */
    reclaimStaleUnixSocket?: true;
    /** The one process admitted (the Session's runner), proven by the kernel; `null` until known: refuse. */
    readTrustedCallerPid(): number | null;
    /** Test seam for the peer-identity boundary (OS process adapter). */
    observePeer?: (socket: Socket) => Promise<ProcessCustodyPeerIdentity | null>;
}>): Promise<Readonly<{ socketPath: string }>> {
    const endpoint = createOwnerOnlyLocalEndpoint({
        endpointPath: input.socketPath,
        windowsPipePrefix: 'happier-session-target-',
        reclaimStaleUnixSocket: input.reclaimStaleUnixSocket,
    });
    const observePeer = input.observePeer ?? (async (socket: Socket) => {
        const windowsPid = endpoint.peerPid(socket);
        if (windowsPid !== undefined) return { pid: windowsPid, uid: null };
        const executablePath = resolveProcessCustodyPeerIdentityExecutable(process.platform);
        return executablePath ? await observeLocalIpcPeerIdentity({ socket, executablePath }).catch(() => null) : null;
    });
    // Same rule as the local Session RPC channel: the kernel-proven peer is this OS user's expected process.
    const isTrusted = (identity: ProcessCustodyPeerIdentity | null) => {
        const trusted = input.readTrustedCallerPid();
        return identity !== null && trusted !== null && identity.pid === trusted
            && (process.platform === 'win32' || identity.uid === process.getuid?.());
    };
    const live = new Set<Socket>();
    const serve = (socket: Socket) => {
        const connection = new AbortController();
        const signal = AbortSignal.any([input.lifetime, connection.signal]);
        socket.once('close', () => connection.abort());
        socket.on('error', () => connection.abort());
        void readRequest(socket).then(async ({ request, rest }) => {
            if (input.workspaceOnly) {
                const { holderPath, rootPath } = input.workspaceOnly;
                const workspaceArgv = sessionTargetWorkspaceHolderArgs(holderPath, rootPath);
                if (request.op !== 'channel' || request.argv.length !== workspaceArgv.length
                    || request.argv.some((argument, index) => argument !== workspaceArgv[index])) {
                    const error = { code: 'session_target_workspace_only', message: 'The relay only serves the admitted workspace holder' };
                    if (request.op === 'exec') socket.end(`${JSON.stringify({ error })}\n`);
                    else socket.destroy();
                    return;
                }
            }
            if (request.op === 'exec') {
                const reply = await input.operations.exec(request.command, signal).then(
                    result => ({ status: result.status, stdout: result.stdout, stderr: result.stderr }),
                    (error: unknown) => ({ error: { code: (error as { code?: unknown })?.code ?? 'session_target_unavailable',
                        message: error instanceof Error ? error.message : String(error) } }));
                socket.end(`${JSON.stringify(reply)}\n`);
                return;
            }
            const channel = input.operations.openChannel(request.argv, signal);
            if (rest.length) channel.write(rest);
            socket.pipe(channel);
            channel.pipe(socket);
            socket.resume();
            // Either end closing is "channel dropped": the holder client reattaches.
            channel.once('close', () => socket.destroy());
            channel.once('error', () => socket.destroy());
            socket.once('close', () => channel.destroy());
        }).catch(() => socket.destroy());
    };
    // A file channel closes stdin before guest publication completes. Keep its
    // stdout half alive until the provider closes it, as for every duplex channel.
    const server: Server = createServer({ allowHalfOpen: true }, socket => {
        live.add(socket);
        socket.once('close', () => live.delete(socket));
        socket.pause();
        void observePeer(socket).then(identity => {
            if (socket.destroyed) return;
            if (!isTrusted(identity)) { socket.destroy(); return; }
            socket.resume();
            serve(socket);
        }, () => socket.destroy());
    });
    await endpoint.listen(server);
    await endpoint.secure();
    const close = () => {
        server.close();
        for (const socket of live) socket.destroy();
        void endpoint.remove();
    };
    if (input.lifetime.aborted) close();
    else input.lifetime.addEventListener('abort', close, { once: true });
    return { socketPath: endpoint.endpointPath };
}

/** The runner side: the target's two operations, reached only through the daemon's relay. */
export function connectSessionTarget(placement: SessionTargetPlacement): SessionHolderTarget {
    const open = (request: RelayRequest): Socket => {
        const socket = connect(placement.relaySocketPath);
        socket.write(`${JSON.stringify(request)}\n`);
        return socket;
    };
    const target: SessionHolderTarget = {
        id: placement.id,
        holderPath: placement.holderPath,
        socketDirectory: placement.socketDirectory,
        prepareLaunch: async (request: Parameters<NonNullable<SessionHolderTarget['prepareLaunch']>>[0]) => {
            const selected = await prepareSessionTargetLaunchFiles({ launch: placement.launch, request,
                exec: command => target.exec(command), openChannel: argv => target.openChannel(argv) });
            return prepareTargetAgentLaunch(placement.launch, { ...request, args: selected.args }, selected.environment);
        },
        exec: (command: string): ReturnType<SessionHolderTarget['exec']> => new Promise((resolve, reject) => {
            const socket = open({ op: 'exec', command });
            const chunks: Buffer[] = [];
            socket.on('data', (chunk: Buffer) => chunks.push(chunk));
            socket.once('error', reject);
            socket.once('close', () => {
                try {
                    const reply = JSON.parse(Buffer.concat(chunks).toString('utf8')) as
                        { status: number; stdout: string; stderr: string } | { error: { code: string; message: string } };
                    if ('error' in reply) reject(Object.assign(new Error(reply.error.message), { code: reply.error.code }));
                    else resolve(reply);
                } catch {
                    reject(Object.assign(new Error('The Session target relay ended without a reply'), { code: 'session_target_unavailable' }));
                }
            });
        }),
        openChannel: (argv: readonly string[]) => open({ op: 'channel', argv }),
    };
    return Object.freeze(target);
}

/** A holder socket path inside the target's private socket directory. */
export function createTargetHolderSocketPath(placement: Pick<SessionTargetPlacement, 'socketDirectory'>): string {
    return posix.join(placement.socketDirectory, `${randomBytes(12).toString('hex')}.sock`);
}

/** The Session's placement handed to its runner by the daemon (null: this Machine). */
export function readSessionTargetPlacement(environment: NodeJS.ProcessEnv): SessionTargetPlacement | null {
    const placement = readSessionTargetWorkspacePlacement(environment);
    return placement?.controllerWorkspace ? null : placement;
}

/** Workspace routing exists for both Agent placements. Agent process routing is guest-only. */
export function readSessionTargetWorkspacePlacement(environment: NodeJS.ProcessEnv): SessionTargetPlacement | null {
    const raw = environment[SESSION_TARGET_PLACEMENT_ENV_KEY];
    if (raw === undefined) return null;
    const parsed: unknown = JSON.parse(raw);
    const placement = parsed as SessionTargetPlacement;
    if (!placement || typeof placement !== 'object' || ![placement.id, placement.holderPath, placement.socketDirectory, placement.relaySocketPath]
        .every(value => typeof value === 'string' && value.length > 0)) {
        throw Object.assign(new Error('The Session target placement is malformed'), { code: 'session_target_unavailable' });
    }
    const workspace = placement.controllerWorkspace;
    if (workspace !== undefined && (!workspace || typeof workspace.rootPath !== 'string'
        || !posix.isAbsolute(workspace.rootPath) || workspace.toolPolicy?.unlistedTools !== 'deny'
        || !Array.isArray(workspace.toolPolicy.allowedTools)
        || workspace.toolPolicy.allowedTools.some(tool => typeof tool !== 'string'))) {
        throw Object.assign(new Error('The controller Session workspace placement is malformed'), { code: 'session_target_unavailable' });
    }
    return placement;
}
