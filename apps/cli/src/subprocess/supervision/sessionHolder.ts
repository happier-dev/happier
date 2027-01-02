import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn, type ChildProcess, type SpawnOptions, type SpawnOptionsWithoutStdio } from 'node:child_process';
import { isPidPresent } from '@happier-dev/cli-common/process';
import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { finished, Readable, Writable, type Duplex } from 'node:stream';
import { constants as osConstants } from 'node:os';
import { clearTimeout, setTimeout } from 'node:timers';

import { resolveSessionHolderExecutablePath } from '@happier-dev/iroh-native/node';

import { readHostedSessionScope, sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { SESSION_HOLDER_CHILD_TAG, SESSION_HOLDER_STREAM_PROCESS_TAG } from './sessionHolderTags';
import { logger } from '@/ui/logger';
import { measureSessionLaunchPhase, startSessionLaunchPhase } from '@/session/creation/sessionLaunchTiming';
import { isOwnerOnlyPath, resolveOwnerOnlySocketRoot } from '@/utils/ipc/ownerOnlyLocalEndpoint';
import type { ProcessEnvInput } from '@/utils/processEnv/buildScopedProcessEnv';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { safeBashSingleQuote } from '@happier-dev/cli-common/ssh';
import { launchWithManagedChannelEnvironment } from '@/machines/managed/channelEnvironmentDelivery';
import { execWorkingDirectoryRefusalMessage } from '@/plugins/runtime/exec/errors';
import { connectSessionTarget, createTargetHolderSocketPath, readSessionTargetPlacement } from './sessionTargetRelay';
import { PROCESS_TERMINATION_GRACE_MS } from './terminationPolicy';
import { readManagedWorkspaceFailureCode } from '@/workspaces/source/managedWorkspaceFailure';
import { resolveHolderWorkspaceCommand } from '@/workspaces/source/holderWorkspaceCommand';
import { PROCESS_OWNER_ENV_KEY, parseProcessOwnerTag } from '@/processes/ownerTag';
import { captureProcessBirthWitness, inspectProcessBirthWitness, ProcessBirthWitnessSchema, type ProcessBirthWitness } from '@/daemon/processIdentity';
import { terminateProcessTree } from '@/processes/terminate/terminateProcessTree';
import { z } from 'zod/mini';
import { createWindowsJobCustodyName, parseProcessCustodyHandshakeLine, resolveProcessCustodySupportExecutable, terminateProcessCustodyByJob } from './processCustody';
import { setHolderReplayRange, type HolderReplayRange } from '@happier-dev/agent-session-host/sessionHolderReplayPosition';

/**
 * Client side of the per-Session holder (`happier-session-holder`, built and
 * shipped with the iroh-native native artifacts). The holder owns the Agent's
 * stdio pipes and process group, so the Session runner can crash or be replaced
 * without ending the Agent; a later runner attaches to the same holder.
 *
 * `SessionHolderChild` exposes the child lifecycle and pipes over the
 * holder socket, so the one process supervisor and every protocol client keep
 * their existing contract. `pid` is the Agent's pid (its own process-group
 * leader), so the existing tree terminator ends the Agent exactly as before.
 *
 * State: a dropped channel means "state unknown, reattach" (`holderDisconnected`);
 * the holder's exit frame reports the Agent's status. Confirmed loss of a local
 * holder ends the stream with unknown Agent status.
 *
 * Replay: each output frame carries a holder sequence number. The client
 * acknowledges a frame after its bytes were delivered to the stdout/stderr
 * consumers (which hand Agent output to the Session's own outbox); unacknowledged
 * frames are replayed to the next attachment. At most the frames delivered but
 * not yet acknowledged when a runner dies can repeat (at-least-once); consumers
 * already commit transcript items under stable ids.
 */

const FRAME_HEADER_BYTES = 5;

/**
 * O(1)-append, O(N)-assembly length-prefixed frame reader shared by live holder
 * attachments (`SessionHolderChild`) and adoptability probes (`readAdoptableHolderHello`).
 * Avoids O(K^2) `Buffer.concat([buffered, chunk])` churn on multi-chunk stdout/replay frames.
 */
class HolderFrameBuffer {
    private chunks: Buffer[] = [];
    private head = 0;
    private offset = 0;
    private totalBytes = 0;

    push(data: Buffer): void {
        if (data.byteLength === 0) return;
        this.chunks.push(data);
        this.totalBytes += data.byteLength;
    }

    takeFrame(): Readonly<{ kind: string; payload: Buffer; ownsPayload: boolean }> | null {
        if (this.totalBytes < FRAME_HEADER_BYTES) return null;
        const first = this.chunks[this.head]!;
        const firstAvail = first.byteLength - this.offset;
        let kindByte: number;
        let length: number;
        if (firstAvail >= FRAME_HEADER_BYTES) {
            kindByte = first[this.offset]!;
            length = first.readUInt32BE(this.offset + 1);
        } else {
            const header = this.peekHeaderBytes();
            kindByte = header[0]!;
            length = header.readUInt32BE(1);
        }
        const frameBytes = FRAME_HEADER_BYTES + length;
        if (this.totalBytes < frameBytes) return null;

        const kind = String.fromCharCode(kindByte);
        if (firstAvail >= frameBytes) {
            const payloadStart = this.offset + FRAME_HEADER_BYTES;
            const payload = first.subarray(payloadStart, payloadStart + length);
            this.advance(frameBytes);
            return { kind, payload, ownsPayload: false };
        }

        this.advance(FRAME_HEADER_BYTES);
        return { kind, payload: this.takeBytesOwned(length), ownsPayload: true };
    }

    private peekHeaderBytes(): Buffer {
        const header = Buffer.allocUnsafe(FRAME_HEADER_BYTES);
        let written = 0;
        let idx = this.head;
        let off = this.offset;
        while (written < FRAME_HEADER_BYTES) {
            const chunk = this.chunks[idx]!;
            const take = Math.min(FRAME_HEADER_BYTES - written, chunk.byteLength - off);
            chunk.copy(header, written, off, off + take);
            written += take;
            idx += 1;
            off = 0;
        }
        return header;
    }

    private compactIfNeeded(): void {
        if (this.head === this.chunks.length) {
            this.chunks.length = 0;
            this.head = 0;
            this.offset = 0;
        } else if (this.head >= 64) {
            this.chunks = this.chunks.slice(this.head);
            this.head = 0;
        }
    }

    private advance(count: number): void {
        let remaining = count;
        this.totalBytes -= count;
        while (remaining > 0) {
            const chunk = this.chunks[this.head]!;
            const avail = chunk.byteLength - this.offset;
            if (remaining < avail) {
                this.offset += remaining;
                return;
            }
            remaining -= avail;
            this.head += 1;
            this.offset = 0;
        }
        this.compactIfNeeded();
    }

    private takeBytesOwned(length: number): Buffer {
        const out = Buffer.allocUnsafe(length);
        let written = 0;
        this.totalBytes -= length;
        while (written < length) {
            const chunk = this.chunks[this.head]!;
            const avail = chunk.byteLength - this.offset;
            const take = Math.min(length - written, avail);
            chunk.copy(out, written, this.offset, this.offset + take);
            written += take;
            if (take < avail) {
                this.offset += take;
            } else {
                this.head += 1;
                this.offset = 0;
            }
        }
        this.compactIfNeeded();
        return out;
    }
}

/**
 * Local Agent-tree roots, indexed by pid so a connection can resolve the scopes that own its
 * observed ancestry or process group without walking other Sessions. Only Agent and managed
 * process roots can match a process group. Holder roots match ancestry only.
 * Windows has no process groups: there the Job a root was started in keeps a command
 * whose own parent has ended (a script started from a script in Git Bash).
 */
type SessionAgentTreeRoot = Readonly<{ scope: object; groupLeader: boolean; jobName?: string }>;
const processHolderScope = {};
const runSessionHolderScope = new AsyncLocalStorage<object>();
const agentTreeRootsByPid = new Map<number, Set<SessionAgentTreeRoot>>();
const agentTreeScopesByJob = new Map<string, object>();

function currentHostedSessionHolderScope(): object {
    return readHostedSessionScope() ?? processHolderScope;
}

export function runWithSessionHolderScope<T>(scope: object | undefined, callback: () => T): T {
    return scope === undefined ? callback() : runSessionHolderScope.run(scope, callback);
}

/** The current Agent tree and its Session MCP endpoint share this scope. */
export function currentSessionHolderScope(): object {
    return runSessionHolderScope.getStore() ?? currentHostedSessionHolderScope();
}

/** The Windows Jobs a census must observe for `readSessionAgentTreeScopes`. */
export function readSessionAgentTreeJobNames(): readonly string[] {
    return [...agentTreeScopesByJob.keys()];
}

export function readSessionAgentTreeScopes(
    ancestors: readonly Readonly<{ pid: number }>[], processGroupId: number | undefined, jobNames: readonly string[] = [],
): ReadonlySet<object> {
    const scopes = new Set<object>();
    for (const jobName of jobNames) {
        const scope = agentTreeScopesByJob.get(jobName);
        if (scope) scopes.add(scope);
    }
    for (const { pid } of ancestors) {
        for (const root of agentTreeRootsByPid.get(pid) ?? []) scopes.add(root.scope);
    }
    if (processGroupId !== undefined) {
        for (const root of agentTreeRootsByPid.get(processGroupId) ?? []) {
            if (root.groupLeader) scopes.add(root.scope);
        }
    }
    return scopes;
}

/**
 * A managed process this Session owns (its custody owner names the Session) roots part of the
 * Session's Agent tree until it exits, like a held Agent.
 */
export function trackSessionManagedProcess(child: Readonly<{ pid?: number }> & Pick<NodeJS.EventEmitter, 'once'>, jobName?: string): void {
    if (child.pid === undefined) return;
    const forget = indexSessionAgentTreeRoot(child.pid, { scope: currentSessionHolderScope(), groupLeader: true, jobName });
    child.once('exit', forget);
    child.once('error', forget);
}

function indexSessionAgentTreeRoot(pid: number, root: SessionAgentTreeRoot): () => void {
    let roots = agentTreeRootsByPid.get(pid);
    if (!roots) agentTreeRootsByPid.set(pid, roots = new Set());
    const indexed = roots;
    indexed.add(root);
    if (root.jobName) agentTreeScopesByJob.set(root.jobName, root.scope);
    return () => {
        if (root.jobName) agentTreeScopesByJob.delete(root.jobName);
        if (indexed.delete(root) && indexed.size === 0) agentTreeRootsByPid.delete(pid);
    };
}

/**
 * A Session MCP relay an Agent in a target started (`holder serve --session-mcp`):
 * the holder admitted it from its Agent tree, answered its upgrade and carries
 * the connection as stream `relay` (stdout = relay → endpoint, stdin = endpoint → relay).
 */
export type SessionMcpRelayAcceptor = (relay: SessionHolderStreamProcess, options: Readonly<{ toolNameMaxLength?: number }>) => void;

/** Each Session's MCP endpoints that serve held relays, by hosted scope and registration identity. */
const sessionMcpRelayAcceptorsByScope = new WeakMap<object, Set<Readonly<{ acceptor: SessionMcpRelayAcceptor; registrationId?: string }>>>();

/** Registers the Session MCP endpoint of `scope` for relays its target holders carry; returns the unregistration. */
export function registerSessionMcpRelayAcceptor(scope: object, acceptor: SessionMcpRelayAcceptor, registrationId?: string): () => void {
    let acceptors = sessionMcpRelayAcceptorsByScope.get(scope);
    if (!acceptors) sessionMcpRelayAcceptorsByScope.set(scope, acceptors = new Set());
    const registration = { acceptor, registrationId };
    acceptors.add(registration);
    return () => { acceptors.delete(registration); };
}

export type SessionHolderHello = Readonly<{ protocol: number; holderPid: number; agentPid: number; replayFrom: number;
    /** The last state a client stored with the `meta` op (null until then). */
    meta?: unknown;
    /** An already-exited Agent still has an output tail to replay. */
    exit?: Readonly<{ code: number | null; signal: number | null }> | null }>;

/**
 * `primary`: the Session's own Agent, the only one the daemon spares when a
 * runner crashes and the respawned runner adopts. Run recovery releases its
 * own held Agents before opening their conversations again.
 */
export type SessionHolderRole = 'primary' | 'auxiliary';

export const HeldExecutionRunAgentSchema = z.strictObject({
    socketPath: z.string().check(z.minLength(1)),
    holder: ProcessBirthWitnessSchema,
    agent: ProcessBirthWitnessSchema,
});
export type HeldExecutionRunAgent = z.infer<typeof HeldExecutionRunAgentSchema>;

/** The native Run launcher supplies custody for this exact holder child. */
export async function captureHeldExecutionRunAgent(child: SessionHolderChild): Promise<HeldExecutionRunAgent | null> {
    await child.attached;
    const { holderPid, pid, socketPath } = child;
    if (child.target || child.role !== 'auxiliary' || child.hasExitedAgent || holderPid === undefined || pid === undefined) return null;
    const [holder, agent] = await Promise.all([captureProcessBirthWitness(holderPid), child.readRecordedAgentBirth()]);
    if (!holder || !agent || child.hasExitedAgent) return null;
    return { socketPath, holder, agent };
}

/** Release only the exact local hold saved by the Run's previous owner. */
export async function releaseHeldExecutionRunAgent(held: HeldExecutionRunAgent): Promise<boolean> {
    const [holder, agent] = await Promise.all([
        inspectProcessBirthWitness(held.holder), inspectProcessBirthWitness(held.agent),
    ]);
    if (holder.status === 'absent' || holder.status === 'reused' || agent.status === 'absent' || agent.status === 'reused') return true;
    if (holder.status !== 'same' || agent.status !== 'same') {
        logger.warn('[SessionHolder] Held Run Agent identity could not be established');
        return false;
    }
    return await stopLocalSessionHolderAgent({ socketPath: held.socketPath, holderPid: held.holder.pid, agentPid: held.agent.pid });
}

/** Single-use hand-off from the daemon to a respawned runner: the held primary Agent to adopt. */
export const SESSION_HOLDER_ADOPT_ENV_KEY = 'HAPPIER_SESSION_HOLDER_ADOPT_V1';

export type SessionHolderAdoptToken = Readonly<{ socketPath: string; holderPid: number; agentPid: number;
    /** The Session turn the Agent was answering when its runner crashed. */
    turnId?: string }>;

/**
 * Set once an adopt attached: the Session turn the adopted Agent is still
 * answering. The Session's turn invariant takes it (single use) to map the
 * backend's provider-started turn onto it.
 */
const SESSION_HOLDER_ADOPTED_TURN_ENV_KEY = 'HAPPIER_SESSION_HOLDER_ADOPTED_TURN_V1';

const adoptedTurnsByEnvironment = new WeakMap<NodeJS.ProcessEnv, string>();

/** The runner's transcript owner consumes the identity that the native turn invariant adopted. */
export function consumeAdoptedSessionTurn(turnId: string, environment = sessionProcessEnvironment()): boolean {
    if (adoptedTurnsByEnvironment.get(environment) !== turnId) return false;
    adoptedTurnsByEnvironment.delete(environment);
    return true;
}

/** The adopted Session turn for this Session environment, taken once. */
export function createSessionHolderAdoptedTurnReader(environment: NodeJS.ProcessEnv = sessionProcessEnvironment()): () => string | null {
    return () => {
        const turnId = environment[SESSION_HOLDER_ADOPTED_TURN_ENV_KEY];
        if (!turnId) return null;
        delete environment[SESSION_HOLDER_ADOPTED_TURN_ENV_KEY];
        adoptedTurnsByEnvironment.set(environment, turnId);
        return turnId;
    };
}

/**
 * One held Agent of a runner, as the daemon records it in the Session marker. A
 * target-held Agent also names the relay its runner reaches the target through
 * (`relaySocketPath`): a restarted daemon serves it again for the surviving runner.
 */
export type SessionHeldAgentV1 = Omit<SessionHolderAdoptToken, 'turnId'> & Readonly<{ role: 'primary'; relaySocketPath?: string }>;

/**
 * A container/sandbox target that holds this Session's Agents (placement "target"):
 * the holder runs inside it, this Machine keeps the runner. Both operations go
 * through the target's Machine provider (`exec`, and the optional `stream` role).
 */
export type SessionHolderTarget = Readonly<{
    /** Stable identity of the target (never a path on this Machine). */
    id: string;
    /** The digest-checked holder executable inside the target. */
    holderPath: string;
    /** A private (0700) directory inside the target for holder sockets. */
    socketDirectory: string;
    /** One finite guest command; resolves with its exit status and output. */
    exec(command: string): Promise<Readonly<{ status: number; stdout: string; stderr: string }>>;
    /** A live non-PTY byte channel running `argv` in the target. */
    openChannel(argv: readonly string[]): Duplex;
    /**
     * The target launch preparation: this Machine's command/cwd mapped into the
     * target and the Agent's target environment (`launch.env` never crosses).
     * Awaits declared-file publication before launch; throws a typed refusal
     * for anything the launch step did not place there.
     */
    prepareLaunch?(launch: Pick<SessionHolderLaunch, 'command' | 'args' | 'cwd' | 'env' | 'requiredFiles' | 'providerEnvironmentKeys' | 'signal'>): Readonly<{ command: string; args: readonly string[]; cwd?: string; env: Readonly<NodeJS.ProcessEnv> }>
        | Promise<Readonly<{ command: string; args: readonly string[]; cwd?: string; env: Readonly<NodeJS.ProcessEnv> }>>;
}>;

export type AgentSessionHolderLaunch =
    | Readonly<{ kind: 'spawn'; executablePath: string; socketPath: string; role: SessionHolderRole; target?: SessionHolderTarget }>
    | Readonly<{ kind: 'adopt'; socketPath: string; role: 'primary'; turnId?: string; target?: SessionHolderTarget;
        expected?: Readonly<{ holderPid: number; agentPid: number }> }>;

export type SessionHolderLaunch = Readonly<{
    executablePath: string;
    socketPath: string;
    command: string;
    args: readonly string[];
    cwd?: string;
    env?: ProcessEnvInput;
    requiredFiles?: readonly string[];
    /** Exact late Provider overlay names admitted for this native Agent launch. */
    providerEnvironmentKeys?: readonly string[];
    signal?: AbortSignal;
    /** Windows: the args are a rendered command-line tail, appended unquoted. */
    windowsVerbatimArguments?: boolean;
    /** A terminal-mode Agent: the holder runs it in a pseudo-terminal of this size, not on pipes. */
    terminal?: Readonly<{ cols: number; rows: number }>;
    /** Placement: the holder and the Agent run in this target, not on this Machine. */
    target?: SessionHolderTarget;
}>;

/**
 * The one decision for an Agent launch's holder, shared by every Agent spawn
 * path (the Exec supervisor and the ACP transport).
 * - A `primary` launch in a runner the daemon handed an adopt token
 *   (`SESSION_HOLDER_ADOPT_ENV_KEY`, single use) attaches to that held Agent;
 *   in a placed Session it is the target's holder, attached through this
 *   runner's relay (the daemon probed it in the target before the hand-off; its
 *   pids are the target's, never checked here).
 * - A Session the daemon placed in a target (`SESSION_TARGET_PLACEMENT_ENV_KEY`)
 *   starts the holder there, through the daemon's relay (`sessionTargetRelay.ts`).
 * - Otherwise a new holder starts the Agent. The holder is a required part of
 *   every build: a missing executable is the typed launch refusal
 *   `session_holder_unavailable`, never a direct spawn without custody.
 */
export function resolveAgentSessionHolderLaunch(input: Readonly<{ role: SessionHolderRole }>): AgentSessionHolderLaunch {
    return resolveSessionProcessHolderLaunch(input)!;
}

/** Placement owns every Session process; only unplaced ordinary helpers remain direct. */
export function resolveSessionProcessHolderLaunch(input: Readonly<{ role?: SessionHolderRole }> = {}): AgentSessionHolderLaunch | null {
    // Placement "target": the daemon placed the holder in the target and relays its provider operations.
    const placement = readSessionTargetPlacement(sessionProcessEnvironment());
    if (input.role === 'primary') {
        const token = consumeSessionHolderAdoptToken();
        if (token) {
            // The hand-off admits this exact holder, including an exited Agent's remaining output.
            // If the holder disappears before attachment, the socket returns the launch failure.
            return Object.freeze({ kind: 'adopt', socketPath: token.socketPath, role: 'primary',
                expected: { holderPid: token.holderPid, agentPid: token.agentPid },
                ...(token.turnId ? { turnId: token.turnId } : {}),
                ...(placement ? { target: connectSessionTarget(placement) } : {}) });
        }
    }
    if (placement) {
        return Object.freeze({ kind: 'spawn', executablePath: placement.holderPath,
            socketPath: input.role === 'primary' && placement.primarySocketPath ? placement.primarySocketPath : createTargetHolderSocketPath(placement),
            role: input.role ?? 'auxiliary', target: connectSessionTarget(placement) });
    }
    if (!input.role) return null;
    return Object.freeze({ kind: 'spawn', executablePath: requireSessionHolderExecutablePath(),
        socketPath: createSessionHolderSocketPath(), role: input.role });
}

export type SessionProcessPtyTarget = Readonly<{
    rootPath: string;
    openHolder(): SessionHolderChild;
}>;

/**
 * Workspace PTYs attach beside the Session Agent, under the same admitted placement. The Session's
 * own terminal-mode Agent is not one of them: it is the target holder's held primary Agent.
 */
export function resolveSessionProcessPtyTarget(): SessionProcessPtyTarget | null {
    const placement = readSessionTargetPlacement(sessionProcessEnvironment());
    if (!placement) return null;
    if (!placement.primarySocketPath || !placement.launch?.workspace) {
        throw new PluginError({ code: 'agent_cli_target_unavailable', retryable: false,
            message: 'The placed Session has no target workspace holder for its terminal' });
    }
    const socketPath = placement.primarySocketPath;
    const workspace = placement.launch.workspace;
    const target = connectSessionTarget(placement);
    return { rootPath: workspace.hostRoot,
        openHolder: () => openSessionHolderWorkspaceClient(socketPath, target) };
}

/** Native process adapters share Exec's placement decision; the OS spawn is only for unplaced work. */
export function spawnSessionProcess(command: string, args: readonly string[], options: SpawnOptions & Readonly<{ requiredFiles?: readonly string[]; targetLaunchSignal?: AbortSignal }>,
    localSpawn: (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess = spawn): ChildProcess | SessionHolderChild {
    return spawnPlacedSessionProcess(command, args, options) ?? localSpawn(command, args, options);
}

/** The deadline/output owner can retain its local execFile path when placement is absent. */
export function spawnPlacedSessionProcess(command: string, args: readonly string[], options: SpawnOptions & Readonly<{ requiredFiles?: readonly string[]; targetLaunchSignal?: AbortSignal }>): SessionHolderChild | null {
    const holder = resolveSessionProcessHolderLaunch();
    if (!holder || holder.kind !== 'spawn') return null;
    const child = spawnSessionHolderChild({ ...holder, command, args,
        ...(typeof options.cwd === 'string' ? { cwd: options.cwd } : {}),
        ...(options.env ? { env: options.env } : {}),
        ...(options.requiredFiles ? { requiredFiles: options.requiredFiles } : {}),
        ...(options.targetLaunchSignal ?? options.signal ? { signal: options.targetLaunchSignal ?? options.signal } : {}),
        ...(options.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}) });
    if (options.stdio === 'inherit') {
        process.stdin.pipe(child.stdin);
        child.stdout.pipe(process.stdout, { end: false });
        child.stderr.pipe(process.stderr, { end: false });
        child.once('close', () => process.stdin.unpipe(child.stdin));
    }
    return child;
}

/** Session Bash/workspace commands share the admitted holder source's cwd and environment policy. */
export function spawnPlacedSessionWorkspaceProcess(command: string, args: readonly string[], options: SpawnOptions): SessionHolderStreamProcess | null {
    const target = resolveSessionProcessPtyTarget();
    if (!target) return null;
    const request = resolveHolderWorkspaceCommand(target.rootPath, {
        command: options.shell ? typeof options.shell === 'string' ? options.shell : 'sh' : command,
        args: options.shell ? ['-c', [command, ...args].join(' ')] : args,
        ...(typeof options.cwd === 'string' ? { cwd: options.cwd } : {}),
        ...(options.env ? { env: options.env } : {}),
    });
    const holder = target.openHolder();
    const child = holder.spawnStream(request);
    child.once('close', () => holder.detach());
    return child;
}

/**
 * The shipped holder executable (also the Session MCP relay Agents launch). Required in every
 * build: absence is the typed refusal `session_holder_unavailable`.
 */
export function requireSessionHolderExecutablePath(options?: Parameters<typeof resolveSessionHolderExecutablePath>[0]): string {
    const executablePath = resolveSessionHolderExecutablePath(options);
    if (!executablePath) {
        throw new PluginError({
            code: 'session_holder_unavailable',
            message: 'The Session holder is missing from this Happier build; rebuild the native artifacts or reinstall Happier',
            retryable: false,
        });
    }
    return executablePath;
}

/**
 * The holder executable as the Session's Agents can run it (the Session MCP relay
 * an Agent launches). Placed Sessions use the target's holder. An isolated local
 * Agent uses the holder shipped in its selected installed CLI payload.
 */
export function resolveAgentSessionHolderExecutablePath(managedHappierBinaryPath?: string): string {
    return readSessionTargetPlacement(sessionProcessEnvironment())?.holderPath ?? requireSessionHolderExecutablePath(
        managedHappierBinaryPath ? { packageRoot: join(dirname(managedHappierBinaryPath), 'node_modules', '@happier-dev', 'iroh-native') } : undefined,
    );
}

/**
 * The daemon records the Session's held primary Agent in its marker; on a runner
 * crash it spares that Agent and hands it to the respawned runner. A runner not
 * started by a daemon has nobody to tell (logged, not an error).
 */
function reportHeldPrimaryAgent(child: SessionHolderChild, sessionId: string | undefined): void {
    // A target-held Agent is recorded with the target's pids (the daemon reaches it through the target).
    const agentPid = child.target ? child.remoteAgentPid : child.pid;
    if (child.role !== 'primary' || !sessionId || child.holderPid === undefined || agentPid === undefined) return;
    const relaySocketPath = child.target ? readSessionTargetPlacement(sessionProcessEnvironment())?.relaySocketPath : undefined;
    const heldAgentsV1 = [{ role: 'primary' as const, socketPath: child.socketPath, holderPid: child.holderPid, agentPid, ...(relaySocketPath ? { relaySocketPath } : {}) }];
    void import('@/daemon/controlClient')
        .then(({ notifyDaemonSessionHolder }) => notifyDaemonSessionHolder({ sessionId, runnerPid: process.pid, heldAgentsV1 }))
        .catch(error => logger.debug('[SessionHolder] Held Agent not recorded with a daemon', { error: String(error) }));
}

/** Whether this Session's runner holds the daemon's hand-off of a held primary Agent (not consumed). */
export function hasSessionHolderAdoptToken(environment: NodeJS.ProcessEnv = sessionProcessEnvironment()): boolean {
    return environment[SESSION_HOLDER_ADOPT_ENV_KEY] !== undefined;
}

function consumeSessionHolderAdoptToken(): SessionHolderAdoptToken | null {
    // The Session's own environment (a host may run several Sessions).
    const environment = sessionProcessEnvironment();
    const raw = environment[SESSION_HOLDER_ADOPT_ENV_KEY];
    if (raw === undefined) return null;
    // Single use: a later primary launch in this runner starts a new Agent.
    delete environment[SESSION_HOLDER_ADOPT_ENV_KEY];
    try {
        const token = JSON.parse(raw) as Partial<SessionHolderAdoptToken>;
        if (typeof token.socketPath === 'string' && typeof token.holderPid === 'number' && typeof token.agentPid === 'number') {
            return Object.freeze({ socketPath: token.socketPath, holderPid: token.holderPid, agentPid: token.agentPid,
                ...(typeof token.turnId === 'string' && token.turnId ? { turnId: token.turnId } : {}) });
        }
    } catch { /* malformed: refused below */ }
    throw new PluginError({ code: 'session_holder_adopt_token_invalid', message: 'The held Agent hand-off is malformed', retryable: false });
}

/**
 * A fresh per-launch holder address. POSIX: a 0700 `happier-h` directory under this user's
 * owner-only socket root (`resolveOwnerOnlySocketRoot`, shared with the local Session channel).
 * Windows: a local named pipe; the holder sets an owner-only DACL and rejects remote clients.
 */
export function createSessionHolderSocketPath(platform: NodeJS.Platform = process.platform): string {
    const id = randomBytes(12).toString('hex');
    if (platform === 'win32') return `\\\\.\\pipe\\happier-holder-${id}`;
    const directory = join(resolveOwnerOnlySocketRoot(join(HOLDER_DIRECTORY_NAME, `${id}.sock`)), HOLDER_DIRECTORY_NAME);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (!isOwnerOnlyPath(directory)) {
        throw Object.assign(new Error('Session holder directory is not private to this user'), { code: 'session_holder_directory_unsafe' });
    }
    return join(directory, `${id}.sock`);
}

/** The Windows Job a holder and its Agent run in, named by the holder's address so a later runner that adopts it finds it. */
export function sessionHolderWindowsJobName(socketPath: string): string {
    return createWindowsJobCustodyName(socketPath.slice(socketPath.lastIndexOf('\\') + 1));
}

/** Short: on macOS the per-user temp root plus this leaf must stay under the socket path limit. */
const HOLDER_DIRECTORY_NAME = 'happier-h';

/** Whether `path` is an address `createSessionHolderSocketPath` hands out on this Machine (its private directory). */
export function isSessionHolderSocketPath(path: string, platform: NodeJS.Platform = process.platform): boolean {
    if (platform === 'win32') return /^\\\\\.\\pipe\\happier-holder-[0-9a-f]{24}$/u.test(path);
    return /^[0-9a-f]{24}\.sock$/u.test(basename(path)) && dirname(path) === dirname(createSessionHolderSocketPath(platform));
}


function encodeFrame(kind: string, payload: Uint8Array): Buffer {
    const header = Buffer.alloc(FRAME_HEADER_BYTES);
    header[0] = kind.charCodeAt(0);
    header.writeUInt32BE(payload.byteLength, 1);
    return Buffer.concat([header, payload]);
}

function signalNumberToName(signal: number | null): NodeJS.Signals | null {
    if (signal === null) return null;
    for (const [name, value] of Object.entries(osConstants.signals)) {
        if (value === signal) return name as NodeJS.Signals;
    }
    return null;
}

function holderSignalName(signal: NodeJS.Signals | number | undefined): string {
    if (signal === undefined) return 'TERM';
    const name = typeof signal === 'number' ? signalNumberToName(signal) ?? 'TERM' : signal;
    return name.replace(/^SIG/, '');
}

/** Holder spawn failures keep Node's errno shape so spawn classification is unchanged. */
function spawnFailureError(ready: Readonly<{ code?: string; kind?: string; errno?: number | null; message?: string }>): NodeJS.ErrnoException {
    const errnoCode = ready.kind === 'NotFound' ? 'ENOENT' : ready.kind === 'PermissionDenied' ? 'EACCES' : ready.code ?? 'session_holder_failed';
    return Object.assign(new Error(ready.message ?? 'Agent could not be started by its holder'), {
        code: errnoCode,
        ...(typeof ready.errno === 'number' ? { errno: -ready.errno } : {}),
        syscall: 'spawn',
    });
}

/**
 * A process the holder started next to the Agent on the client's request (Git,
 * search, a language server, the custody helper): its pipes ride the holder
 * channel as numbered `O`/`E`/`X` frames and replay under the same ack rule.
 * Shaped like a child process for the workspace source's consumers.
 */
/**
 * The holder owns the real OS process. A Node ChildProcess constructor would
 * allocate a libuv handle that stays rooted because this proxy never spawns it.
 */
abstract class HolderProcess extends EventEmitter {
    pid: number | undefined;
    exitCode: number | null = null;
    signalCode: NodeJS.Signals | null = null;
    readonly killed = false;
}

function workspaceHolderUnavailable(cause?: Error): PluginError {
    return new PluginError({ code: 'agent_cli_target_unavailable', retryable: false,
        message: 'The Session target workspace holder is unavailable' }, cause ? { cause } : undefined);
}

export class SessionHolderStreamProcess extends HolderProcess {
    readonly [SESSION_HOLDER_STREAM_PROCESS_TAG] = true as const;
    readonly stdin: Writable;
    readonly stdout = new Readable({ read() {} });
    readonly stderr = new Readable({ read() {} });
    declare readonly stdio: [Writable, Readable, Readable, undefined, undefined];
    streamId: number | undefined;
    private exited = false;
    private stdoutSink?: Writable;

    constructor(private readonly holder: SessionHolderChild) {
        super();
        this.stdin = new Writable({
            write: (chunk: Buffer, _encoding, callback) => this.whenStarted(id => holder.sendStreamFrame('I', id, chunk, callback), callback),
            final: (callback) => this.whenStarted(id => holder.sendStreamFrame('C', id, new Uint8Array(), callback), callback),
        });
        Object.defineProperty(this, 'stdio', { value: [this.stdin, this.stdout, this.stderr, undefined, undefined], configurable: true });
    }

    /** A redirected pipe is closed only after its destination has consumed every byte. */
    pipeStdoutTo(sink: Writable): void {
        this.stdoutSink = sink;
        sink.once('error', error => this.emit('error', error));
        this.stdout.pipe(sink);
    }

    private whenStarted(send: (id: number) => void, callback: (error?: Error | null) => void): void {
        if (this.streamId !== undefined) { send(this.streamId); return; }
        if (this.exited) { callback(Object.assign(new Error('Stream process is not running'), { code: 'EPIPE' })); return; }
        const started = () => {
            this.off('error', failed);
            send(this.streamId!);
        };
        const failed = (error: Error) => {
            this.off('spawn', started);
            callback(error);
        };
        this.once('spawn', started);
        this.once('error', failed);
    }

    /** Terminal streams: new size in character cells. */
    resize(cols: number, rows: number): void {
        if (this.streamId === undefined || this.exited) return;
        void this.holder.request({ op: 'resize', stream: this.streamId, cols, rows });
    }

    /** Signals the stream's process group in the target. */
    kill(signal: NodeJS.Signals | number = 'SIGTERM'): boolean {
        if (this.streamId === undefined || this.exited) return false;
        void this.holder.request({ op: 'kill', stream: this.streamId, signal: holderSignalName(signal) });
        return true;
    }

    /** TERM, then KILL after `graceMs`, settled by the stream's exit frame. */
    async terminateTree(graceMs: number = PROCESS_TERMINATION_GRACE_MS): Promise<void> {
        if (this.exited) return;
        if (this.streamId === undefined) {
            await new Promise<void>(resolve => {
                const ready = () => { this.off('spawn', ready); this.off('exit', ready); resolve(); };
                this.once('spawn', ready);
                this.once('exit', ready);
            });
        }
        if (this.exited) return;
        const exited = new Promise<void>(resolve => this.once('exit', () => resolve()));
        this.kill('SIGTERM');
        let timer: NodeJS.Timeout | undefined;
        const grace = new Promise<'grace'>(resolve => { timer = setTimeout(() => resolve('grace'), graceMs); });
        try {
            if (await Promise.race([exited, grace]) === 'grace') { this.kill('SIGKILL'); await exited; }
        } finally { clearTimeout(timer); }
    }

    /** @internal Holder frames for this stream. */
    deliver(kind: 'O' | 'E' | 'X', body: Buffer): void {
        if (kind === 'O') { this.stdout.push(body); return; }
        if (kind === 'E') { this.stderr.push(body); return; }
        const status = JSON.parse(body.toString('utf8')) as { code: number | null; signal: number | null };
        this.observeExit(status.code, signalNumberToName(status.signal));
    }

    /** @internal */
    observeExit(code: number | null, signal: NodeJS.Signals | null): void {
        if (this.exited) return;
        this.exited = true;
        this.exitCode = code;
        this.signalCode = signal;
        this.stdout.push(null);
        this.stderr.push(null);
        this.emit('exit', code, signal);
        // `close` includes a redirected pipe's writable completion, so its owner
        // can safely close the descriptor after observing this event.
        let pending = this.stdoutSink ? 3 : 2;
        const done = () => { if (--pending === 0) this.emit('close', code, signal); };
        if (this.stdoutSink) finished(this.stdoutSink, done);
        for (const stream of [this.stdout, this.stderr]) {
            if (stream.readableEnded) done();
            else { stream.once('end', done); if (stream.listenerCount('data') === 0) stream.resume(); }
        }
    }
}

/** Holder clients of this process with a live channel (a session host holds one per held Agent). */
const attachedHolderClients = new Set<SessionHolderChild>();

/**
 * Host handover: every attached holder client acknowledges what it delivered and closes its channel,
 * leaving each Agent running in its holder for the next host to adopt.
 */
/**
 * Host handover, first step: attached holder clients stop taking Agent output. What they did not
 * take stays unacknowledged in each holder and is replayed to the next host.
 */
export function pauseSessionHolderDelivery(): void {
    for (const client of attachedHolderClients) client.pauseDelivery();
}

export async function handOverSessionHolderClients(): Promise<void> {
    await Promise.all([...attachedHolderClients].map(client => client.handOver()));
}

export function acceptHeldSessionTerminalTurn(): void {
    const scope = currentHostedSessionHolderScope();
    for (const client of attachedHolderClients) client.acceptScopedTranscriptTurn(scope);
}

export function hasExitingHeldSessionTranscript(): boolean {
    const scope = currentHostedSessionHolderScope();
    for (const client of attachedHolderClients) {
        if (client.hasScopedTranscriptExit(scope)) return true;
    }
    return false;
}

type PendingHolderCreditFrame = {
    unread: Array<readonly [start: number, end: number]>;
    terminal: boolean;
};

type HolderTranscriptCredit = {
    through: number;
    terminalAccepted: boolean;
    pending: Map<number, PendingHolderCreditFrame>;
    acceptAfterTurn: Array<() => void>;
};

export class SessionHolderChild extends HolderProcess {
    readonly [SESSION_HOLDER_CHILD_TAG] = true as const;
    declare stdin: Writable;
    declare stdout: Readable;
    declare stderr: Readable;
    declare readonly stdio: [Writable, Readable, Readable, undefined, undefined];

    /** Holder address; a later runner attaches to the same Agent through it. */
    readonly socketPath: string;
    readonly role: SessionHolderRole;
    /** Set when the holder runs in a target: its pids are the target's, never this Machine's. */
    readonly target: SessionHolderTarget | undefined;
    /** Set when this client could not reach its holder (a later request opens a new client). */
    holderConnectionFailed = false;
    /** Why the server of a finite workspace channel went away, when its channel said so. */
    holderFailureCode: string | undefined;
    /** The Agent's pid in the target (a held target Agent has no local `pid`). */
    remoteAgentPid: number | undefined;
    holderPid: number | undefined;
    /** The state the previous runner stored (`meta` op); null for a fresh launch. */
    adoptedMeta: unknown = null;
    /** Settles once the holder said hello, so `adoptedMeta` is known. */
    readonly attached: Promise<void>;
    private resolveAttached!: () => void;
    private socket: Duplex | null = null;
    private reattaching = false;
    /** The current attachment received the holder's hello (it was live). */
    private attachmentLive = false;
    private frameBuffer = new HolderFrameBuffer();
    private exitSeen = false;
    private closed = false;
    private finiteWorkspaceChannel = false;
    // Plain push streams: a flowing consumer receives each chunk synchronously
    // inside `push`, and anything not yet consumed is visible as readableLength,
    // which is what acknowledgement relies on.
    private readonly stdoutStream = new Readable({ read() {} });
    private readonly stderrStream = new Readable({ read() {} });
    private streamsEnded = false;
    private readonly pendingReplies = new Map<string, (reply: Record<string, unknown>) => void>();
    private readonly streams = new Map<number, SessionHolderStreamProcess>();
    /** Stream frames that arrived before their `spawn` reply named the stream. */
    private readonly unclaimedStreamFrames = new Map<number, Array<['O' | 'E' | 'X', Buffer]>>();
    private nextReplyId = 1;
    /** The endpoint that takes the relays this holder carries. */
    private readonly holderScope = currentSessionHolderScope();
    private readonly transcriptScope = currentHostedSessionHolderScope();
    private releaseAgentTree: (() => void) | undefined;
    private agentBirth: Promise<ProcessBirthWitness | null> | undefined;
    private holderInstanceId: string | undefined;
    /** The hello can report a terminal Agent before replay reaches its exit frame. */
    private exitedOnAttach = false;

    get hasExitedAgent(): boolean {
        return this.exitedOnAttach || this.exitSeen;
    }
    private transcriptCredit: HolderTranscriptCredit | undefined;

    constructor(socketPath: string, role: SessionHolderRole = 'auxiliary', target?: SessionHolderTarget,
        readonly windowsJob?: Readonly<{ executablePath: string; jobName: string; launched: Promise<boolean> }>) {
        super();
        this.socketPath = socketPath;
        this.role = role;
        this.target = target;
        this.attached = new Promise(resolve => { this.resolveAttached = resolve; });
        // A holder that never said hello leaves nothing to wait for.
        this.once('error', () => {
            this.releaseAgentTree?.();
            this.resolveAttached();
        });
        const stdin = new Writable({
            write: (chunk: Buffer, _encoding, callback) => this.sendFrame('i', chunk, callback),
            final: (callback) => this.sendFrame('c', new Uint8Array(), callback),
        });
        Object.defineProperty(this, 'stdin', { value: stdin, writable: true, configurable: true });
        Object.defineProperty(this, 'stdout', { value: this.stdoutStream, writable: true, configurable: true });
        Object.defineProperty(this, 'stderr', { value: this.stderrStream, writable: true, configurable: true });
        Object.defineProperty(this, 'stdio', { value: [stdin, this.stdoutStream, this.stderrStream, undefined, undefined], configurable: true });
    }

    /** Publish the local roots when launch, readiness or adoption gives us their pids. */
    trackAgentTree(): void {
        this.releaseAgentTree?.();
        // A target's pids are not local. A detached or exited holder cannot admit new peers.
        if (this.target || this.closed || this.hasExitedAgent) return;
        const agentPid = this.pid;
        const holderPid = this.holderPid;
        if (!this.agentBirth && agentPid !== undefined && holderPid !== undefined) {
            // Record the Agent while its holder still owns it. A PID read after loss can name a different process.
            this.agentBirth = captureProcessBirthWitness(agentPid, {}, holderPid);
        }
        const releaseHolder = this.holderPid === undefined ? undefined
            : indexSessionAgentTreeRoot(this.holderPid, { scope: this.holderScope, groupLeader: false,
                ...(process.platform === 'win32' ? { jobName: sessionHolderWindowsJobName(this.socketPath) } : {}) });
        const releaseAgent = this.pid === undefined ? undefined
            : indexSessionAgentTreeRoot(this.pid, { scope: this.holderScope, groupLeader: true });
        this.releaseAgentTree = () => {
            releaseHolder?.();
            releaseAgent?.();
            this.releaseAgentTree = undefined;
        };
    }

    readRecordedAgentBirth(): Promise<ProcessBirthWitness | null> | undefined {
        return this.agentBirth;
    }

    /** Asks the holder to signal the Agent's process group (Windows: the Agent root). */
    kill(signal?: NodeJS.Signals | number): boolean {
        if (this.exitSeen || !this.socket) return false;
        void this.request({ op: 'signal', signal: holderSignalName(signal) });
        return true;
    }

    /**
     * Stop through the held Agent's native custody. Local Windows auxiliary
     * holders have an exclusive Job. Target holders signal their group and
     * report observed exit over the control channel.
     */
    async terminateGroup(options: Readonly<{ graceMs: number; firstSignal?: 'SIGHUP' | 'SIGINT' | 'SIGTERM' | 'SIGKILL' }>): Promise<void> {
        if (this.windowsJob) {
            // The launcher confirms ownership before the holder's control channel attaches.
            if (!await this.windowsJob.launched) throw new Error('Held Agent Job ownership could not be verified');
            const outcome = await terminateProcessCustodyByJob(this.windowsJob);
            if (outcome !== 'absent') throw new Error('Held Agent Job termination could not be verified');
            this.observeExit({ code: null, signal: null });
            this.observeStreamsClosed();
            return;
        }
        if (this.exitSeen) return;
        const { promise: stopped, resolve: resolveStop } = Promise.withResolvers<{ error: unknown } | undefined>();
        const observeStop = () => resolveStop(undefined);
        const failStop = (failure: { error: string }) => resolveStop(failure);
        this.once('exit', observeStop);
        // A refused startup closes the child without an exit event.
        this.once('close', observeStop);
        let timer: NodeJS.Timeout | undefined;
        try {
            await this.request({ op: 'signal', signal: holderSignalName(options.firstSignal ?? 'SIGTERM') });
            if (this.exitSeen) return;
            const graceElapsed = new Promise<'grace'>(resolve => { timer = setTimeout(() => resolve('grace'), options.graceMs); });
            if (await Promise.race([stopped, graceElapsed]) === 'grace') {
                this.once('holderReattachFailed', failStop);
                const reply = await this.request({ op: 'signal', signal: 'KILL' });
                const failure = reply.ok === true || this.exitSeen ? await stopped : reply;
                if (failure) {
                    throw new PluginError({ code: 'plugin_exec_termination_incomplete',
                        message: 'Plugin process termination could not be verified', retryable: true }, { cause: failure.error });
                }
            }
        } finally {
            clearTimeout(timer);
            this.off('exit', observeStop);
            this.off('close', observeStop);
            this.off('holderReattachFailed', failStop);
        }
    }

    /**
     * Starts a process next to the Agent (`cwd` relative to the Session root the
     * holder runs in). Returns at once; `spawn` or `error` (`ENOENT`, `EACCES`,
     * `workspace_root_unsafe`) follows, so listeners attach first.
     */
    spawnStream(request: Readonly<{ argv: readonly string[]; cwd?: string; env?: Readonly<Record<string, string>> }>
        | Readonly<{ op: 'pty'; argv: readonly string[]; cwd?: string; env?: Readonly<Record<string, string>>; cols: number; rows: number }>
        | Readonly<{ op: 'watch'; path: string; recursive: boolean }>): SessionHolderStreamProcess {
        const process = new SessionHolderStreamProcess(this);
        const body = 'op' in request ? { ...request, ...('argv' in request ? { argv: [...request.argv] } : {}) }
            : { op: 'spawn', argv: [...request.argv], ...(request.cwd ? { cwd: request.cwd } : {}), ...(request.env ? { env: request.env } : {}) };
        const label = 'argv' in request ? request.argv[0] : 'watch';
        const refuseStart = (error: unknown) => {
            process.emit('error', error instanceof Error ? error : new Error(String(error)));
            process.observeExit(null, null);
        };
        void this.request(body)
            .then((reply) => {
                const value = reply.value as { stream?: unknown } | undefined;
                if (reply.ok !== true || typeof value?.stream !== 'number') {
                    const code = typeof reply.code === 'string' ? reply.code : typeof reply.error === 'string' ? reply.error : 'spawn_failed';
                    const rpcErrorCode = readRpcErrorCode(reply);
                    refuseStart((this.target || this.finiteWorkspaceChannel) && code === 'holder_disconnected'
                        ? workspaceHolderUnavailable()
                        : Object.assign(new Error(rpcErrorCode ? 'The server this folder is on can’t be reached'
                            : `Session holder could not start ${label}`), { code, syscall: 'spawn',
                            ...(rpcErrorCode ? { rpcErrorCode } : {}) }));
                    return;
                }
                this.registerStream(value.stream, process);
            }, refuseStart);
        return process;
    }

    /** A target-local loopback listener; accepted sockets use the incumbent byte streams. */
    async listenLoopback(accept: (connection: SessionHolderStreamProcess) => void): Promise<string> {
        const reply = await this.request({ op: 'loopback-listen' });
        const value = reply.value as { stream?: unknown; origin?: unknown } | undefined;
        if (reply.ok !== true || typeof value?.stream !== 'number' || typeof value.origin !== 'string') {
            throw new PluginError({ code: 'session_holder_unavailable', retryable: false,
                message: 'The Session target cannot expose its Provider consumer' });
        }
        const listener = new SessionHolderStreamProcess(this);
        const lines = createInterface({ input: listener.stdout });
        lines.on('line', line => {
            const accepted: unknown = JSON.parse(line);
            if (typeof accepted !== 'object' || accepted === null || !('stream' in accepted)
                || typeof accepted.stream !== 'number') return;
            const connection = new SessionHolderStreamProcess(this);
            accept(connection);
            this.registerStream(accepted.stream, connection);
        });
        listener.once('exit', () => lines.close());
        this.registerStream(value.stream, listener);
        return value.origin;
    }

    private registerStream(id: number, stream: SessionHolderStreamProcess): void {
        stream.streamId = id;
        this.streams.set(id, stream);
        stream.once('exit', () => this.streams.delete(id));
        stream.emit('spawn');
        for (const [kind, body] of this.unclaimedStreamFrames.get(id) ?? []) stream.deliver(kind, body);
        this.unclaimedStreamFrames.delete(id);
    }

    /** @internal Stream stdin frames (`I` bytes, `C` end). */
    sendStreamFrame(kind: 'I' | 'C', stream: number, bytes: Uint8Array, callback: (error?: Error | null) => void): void {
        const payload = Buffer.alloc(4 + bytes.byteLength);
        payload.writeUInt32BE(stream, 0);
        payload.set(bytes, 4);
        this.sendFrame(kind, payload, callback);
    }

    /** Opens a channel to this child's holder: a local socket, or the target's provider channel. */
    openChannel(): Duplex {
        return this.target
            ? this.target.openChannel([this.target.holderPath, 'attach', '--socket', this.socketPath])
            : connect(this.socketPath);
    }

    /**
     * A dropped target channel leaves the Agent's state unknown: attach again. The
     * holder replays every frame no attachment acknowledged, including output
     * after the Agent exits. Frames already delivered are skipped. Input written
     * meanwhile waits for the new channel.
     */
    reattach(): Promise<void> {
        if (this.socket || this.closed || this.streamsEnded || (this.exitSeen && !this.target)) return Promise.resolve();
        this.reattaching = true;
        return new Promise<void>((resolve, reject) => connectHolder(this, () => resolve(), reject)).catch((error: unknown) => {
            this.reattaching = false;
            // Input queued for this attach fails like any write to an unattached holder; the next write tries again.
            for (const [, , callback] of this.pendingFrames.splice(0)) callback(Object.assign(new Error('Session holder is not attached'), { code: 'EPIPE' }));
            this.emit('holderReattachFailed', this.workspaceChannelFailure(error));
            throw error;
        });
    }

    /**
     * Host handover: acknowledge the output this client delivered, then close its channel once the
     * acknowledgement is written. The Agent keeps running in its holder; a newer host adopts it and
     * receives only what was never delivered here.
     */
    handOver(): Promise<void> {
        const socket = this.socket;
        if (!socket || socket.destroyed) return Promise.resolve();
        this.acknowledgeDelivered();
        this.closed = true;
        this.releaseAgentTree?.();
        this.socket = null;
        return new Promise((resolve) => {
            socket.once('close', () => resolve());
            socket.end(() => socket.destroy());
        });
    }

    /** Stops delivering Agent output; undelivered frames stay unacknowledged in the holder. */
    pauseDelivery(): void {
        this.deliveryPaused = true;
    }

    /** Leaves the Agent running and the holder holding it, for a later attach. */
    detach(): void {
        this.closed = true;
        this.releaseAgentTree?.();
        this.socket?.destroy();
        this.socket = null;
    }

    /** A terminal-mode Agent (`terminal` launch): its terminal's new size in character cells. */
    async resizeTerminal(cols: number, rows: number): Promise<boolean> {
        if (this.exitSeen || this.closed) return false;
        const reply = await this.request({ op: 'resize', cols: Math.trunc(cols), rows: Math.trunc(rows) });
        return reply.ok === true;
    }

    /**
     * Stores the adopt state in the holder for the next runner. Fire-and-forget on
     * the same socket as the Agent's input, so it is written before input sent after it.
     */
    publishAdoptState(value: unknown): void {
        if (this.exitSeen || this.closed) return;
        void this.request({ op: 'meta', value });
    }

    request(body: Readonly<Record<string, unknown>>): Promise<Record<string, unknown>> {
        const id = String(this.nextReplyId++);
        return new Promise((resolve) => {
            this.pendingReplies.set(id, resolve);
            this.sendFrame('q', Buffer.from(JSON.stringify({ ...body, id }), 'utf8'), (error) => {
                if (!error) return;
                this.pendingReplies.delete(id);
                resolve({ id, ...this.workspaceChannelFailure(this.socket?.errored ?? error) });
            });
        });
    }

    attachSocket(socket: Duplex, onHello: (hello: SessionHolderHello) => void, pauseAfterHello = false): void {
        this.socket = socket;
        attachedHolderClients.add(this);
        this.attachedOnce = true;
        this.attachmentLive = false;
        // The former connection may have broken inside a message. The holder sends everything unacknowledged again.
        this.frameBuffer = new HolderFrameBuffer();
        for (const [kind, payload, callback] of this.pendingFrames.splice(0)) this.sendFrame(kind, payload, callback);
        this.onHello = onHello;
        this.pauseAfterHello = pauseAfterHello;
        socket.on('data', (data: Buffer) => {
            this.frameBuffer.push(data);
            this.deliverFrames();
        });
        for (const stream of [this.stdoutStream, this.stderrStream]) {
            // Buffered output reaches its consumer when it starts reading; the
            // flush runs after `resume`, so acknowledge once it has run.
            stream.on('resume', () => setImmediate(() => this.acknowledgeDelivered()));
        }
        socket.on('error', () => { /* `close` below owns the outcome. */ });
        socket.on('close', () => {
            if (this.socket === socket) {
                this.socket = null;
                this.releaseAgentTree?.();
            }
            if (!this.socket) attachedHolderClients.delete(this);
            const failure = this.workspaceChannelFailure(socket.errored);
            for (const [id, resolve] of this.pendingReplies) resolve({ id, ...failure });
            this.pendingReplies.clear();
            if (this.closed) return;
            if (this.socketPath.endsWith('.ops')) this.endWorkspaceConnection();
            if (!this.target && this.attachmentLive && this.pid !== undefined && this.holderPid !== undefined) {
                if (!isPidPresent(this.holderPid)) {
                    void this.observeLocalHolderEnd();
                    return;
                }
                if (!this.exitSeen) {
                    const holderPid = this.holderPid;
                    // The workspace listener does not displace an Agent attachment.
                    // Transport connect is enough to finish the probe, even without a hello.
                    const probe = connect(`${this.socketPath}.ops`);
                    probe.once('error', () => { /* Close owns the outcome, regardless of the transport error. */ });
                    probe.once('connect', () => probe.destroy());
                    probe.once('close', () => {
                        if (this.closed || this.socket) return;
                        if (!isPidPresent(holderPid)) void this.observeLocalHolderEnd();
                        else this.emit('holderDisconnected');
                    });
                    return;
                }
            }
            if (this.exitSeen && (!this.target || this.streamsEnded)) {
                if (!this.streamsEnded) this.emit('holderDisconnected');
                return;
            }
            if (this.finiteWorkspaceChannel) {
                this.closed = true;
                this.holderConnectionFailed = true;
                this.holderFailureCode = failure.rpcErrorCode;
                this.endWorkspaceConnection(failure.rpcErrorCode ? socket.errored ?? undefined : undefined);
                this.emit('holderDisconnected');
                return;
            }
            // A live holder can lose its channel during handover. A target's pids
            // are not this Machine's, so the target client reattaches instead.
            if (this.target) {
                this.emit('holderDisconnected');
                // One reattach per live channel that dropped; a channel that never
                // reached the holder is reported, not retried.
                if (this.attachmentLive) {
                    this.reattach().catch(error => {
                        if (this.exitSeen && !this.streamsEnded && !this.closed) {
                            this.holderConnectionFailed = true;
                            this.observeStreamsClosed();
                            return;
                        }
                        logger.debug('[SessionHolder] Target reattach failed; Agent state unknown', { error: String(error) });
                    });
                }
                return;
            }
            this.emit('holderDisconnected');
        });
    }

    /**
     * The holder ends a workspace client's commands with its connection and numbers the output of
     * the next one from 1 again. Kept numbers would skip that output, and its command would never end.
     */
    private endWorkspaceConnection(error: Error = workspaceHolderUnavailable()): void {
        this.deliveredSeq = 0;
        this.acknowledgedSeq = 0;
        this.unclaimedStreamFrames.clear();
        for (const stream of this.streams.values()) {
            // Not every stream has an error listener (a loopback connection); its exit still tells the owner.
            if (stream.listenerCount('error') > 0) stream.emit('error', error);
            stream.observeExit(null, null);
        }
    }

    /** A finite workspace-only process has no socket to reconnect to. */
    attachWorkspaceChannel(channel: Duplex, onHello: (hello: SessionHolderHello) => void): void {
        this.finiteWorkspaceChannel = true;
        this.attachSocket(channel, onHello);
    }

    private workspaceChannelFailure(error: unknown): Readonly<{ ok: false; error: string; rpcErrorCode?: string }> {
        const code = this.finiteWorkspaceChannel ? readManagedWorkspaceFailureCode(error) : undefined;
        return { ok: false, error: code ?? 'holder_disconnected', ...(code ? { rpcErrorCode: code } : {}) };
    }

    /** The Agent never started: queued input fails instead of waiting forever. */
    abandonPendingInput(error: Error): void {
        this.closed = true;
        this.exitSeen = true;
        for (const [, , callback] of this.pendingFrames.splice(0)) callback(error);
        this.stdoutStream.push(null);
        this.stderrStream.push(null);
        // Match a failed OS spawn: error first, then closed pipes and close.
        process.nextTick(() => this.emit('close', null, null));
    }

    /** Install the transcript receipt owner before the protocol starts taking output. */
    enableTranscriptCommitCredit(): void {
        if (this.transcriptCredit) return;
        this.transcriptCredit = { through: this.acknowledgedSeq, terminalAccepted: false, pending: new Map(), acceptAfterTurn: [] };
    }

    acceptTranscriptRange(range: HolderReplayRange): void {
        const credit = this.transcriptCredit;
        if (!credit || range.holderInstanceId !== this.holderInstanceId) return;
        for (let seq = Math.max(range.start.sequence, credit.through + 1);
            seq <= Math.min(range.end.sequence, this.deliveredSeq); seq += 1) {
            const frame = credit.pending.get(seq);
            if (!frame?.unread.length) continue;
            const start = seq === range.start.sequence ? range.start.byteOffset : 0;
            const end = seq === range.end.sequence ? range.end.byteOffset : Infinity;
            const remaining: PendingHolderCreditFrame['unread'] = [];
            for (const [left, right] of frame.unread) {
                if (end <= left || start >= right) remaining.push([left, right]);
                else {
                    if (left < start) remaining.push([left, start]);
                    if (end < right) remaining.push([end, right]);
                }
            }
            frame.unread = remaining;
        }
        this.acknowledgeDelivered();
    }

    acceptTranscriptResponse(range: HolderReplayRange, afterTerminalTurn?: () => void): void {
        if (afterTerminalTurn && this.transcriptCredit) {
            this.transcriptCredit.acceptAfterTurn.push(() => {
                afterTerminalTurn();
                this.acceptTranscriptRange(range);
            });
            return;
        }
        this.acceptTranscriptRange(range);
    }

    acceptScopedTranscriptTurn(scope: object): void {
        if (scope !== this.transcriptScope || !this.transcriptCredit) return;
        for (const accept of this.transcriptCredit.acceptAfterTurn.splice(0)) accept();
        this.acceptTranscriptExit();
    }

    hasScopedTranscriptExit(scope: object): boolean {
        return scope === this.transcriptScope && this.transcriptCredit !== undefined && this.exitSeen;
    }

    /** The existing Session turn owner has durably settled the exited Agent. */
    acceptTranscriptExit(): void {
        if (!this.transcriptCredit || !this.exitSeen) return;
        this.transcriptCredit.terminalAccepted = true;
        this.acknowledgeDelivered();
    }

    /** This runner has ended its Agent and leaves it to no successor: what was not committed keeps no holder waiting. */
    releaseTranscriptCredit(): void {
        this.transcriptCredit = undefined;
        this.stdoutStream.resume();
        this.stderrStream.resume();
        this.acknowledgeDelivered();
    }

    /** An adopting caller wires its listeners first, then starts delivery. */
    resumeDelivery(): void {
        // Called before the hello when adopting by address: the hello must not pause again.
        this.deliveryResumed = true;
        this.deliveryPaused = false;
        this.deliverFrames();
    }

    private deliveryResumed = false;

    private onHello: ((hello: SessionHolderHello) => void) | null = null;
    private attachedOnce = false;
    private readonly pendingFrames: Array<[string, Uint8Array, (error?: Error | null) => void]> = [];
    private pauseAfterHello = false;
    private deliveryPaused = false;
    private deliveredSeq = 0;
    private acknowledgedSeq = 0;

    private deliverFrames(): void {
        while (!this.deliveryPaused) {
            const frame = this.frameBuffer.takeFrame();
            if (!frame) break;
            const { kind, payload } = frame;
            if (kind === 'H') {
                const hello = JSON.parse(payload.toString('utf8')) as SessionHolderHello;
                this.attachmentLive = true;
                this.reattaching = false;
                this.adoptedMeta = hello.meta ?? null;
                this.exitedOnAttach = hello.exit != null;
                // The socket nonce and native holder PID survive attachment changes.
                // A placed holder can reuse an address when replaced.
                if (this.role === 'primary') {
                    this.holderInstanceId = createHash('sha256').update(`${this.socketPath}\0${hello.holderPid}`).digest('hex');
                }
                if (this.transcriptCredit) {
                    this.transcriptCredit.through = Math.max(this.transcriptCredit.through, hello.replayFrom - 1);
                    // An acknowledgement written on the prior socket may not have reached the holder.
                    this.acknowledgedSeq = hello.replayFrom - 1;
                }
                this.resolveAttached();
                if (this.pauseAfterHello && !this.deliveryResumed) this.deliveryPaused = true;
                this.onHello?.(hello);
                continue;
            }
            if (kind === 'r') {
                const reply = JSON.parse(payload.toString('utf8')) as Record<string, unknown>;
                const id = typeof reply.id === 'string' ? reply.id : '';
                this.pendingReplies.get(id)?.(reply);
                this.pendingReplies.delete(id);
                continue;
            }
            const seq = Number(payload.readBigUInt64BE(0));
            const body = payload.subarray(8);
            // A replayed frame this attachment already delivered is skipped.
            if (seq <= this.deliveredSeq) continue;
            this.deliveredSeq = seq;
            const credit = this.transcriptCredit;
            if (credit) {
                credit.pending.set(seq, {
                    unread: kind === 'o' && body.length > 0 ? [[0, body.length]] : [],
                    terminal: kind === 'x' || kind === 'z',
                });
            }
            if (kind === 'o') {
                const bytes = Buffer.from(body);
                const holderInstanceId = this.holderInstanceId;
                this.stdoutStream.push(holderInstanceId ? setHolderReplayRange(bytes, {
                    holderInstanceId,
                    start: { sequence: seq, byteOffset: 0 },
                    end: { sequence: seq, byteOffset: bytes.byteLength },
                }) : bytes);
            }
            else if (kind === 'e') this.stderrStream.push(Buffer.from(body));
            else if (kind === 'x') this.observeExit(JSON.parse(body.toString('utf8')) as { code: number | null; signal: number | null });
            else if (kind === 'z') this.observeStreamsClosed();
            else if (kind === 'M') this.acceptSessionMcpRelay(body.readUInt32BE(0), body.subarray(4));
            else if (kind === 'O' || kind === 'E' || kind === 'X') {
                const stream = body.readUInt32BE(0);
                const data = Buffer.from(body.subarray(4));
                const owner = this.streams.get(stream);
                if (owner) owner.deliver(kind, data);
                else {
                    // Output (or the exit) may beat the `spawn` reply on the channel.
                    const pending = this.unclaimedStreamFrames.get(stream) ?? [];
                    pending.push([kind, data]);
                    this.unclaimedStreamFrames.set(stream, pending);
                }
            }
        }
        this.acknowledgeDelivered();
    }

    /** A relay the holder admitted (`M`): its stream goes to the Session's MCP endpoint, or is closed when none serves. */
    private acceptSessionMcpRelay(stream: number, body: Buffer): void {
        const relay = new SessionHolderStreamProcess(this);
        relay.streamId = stream;
        this.streams.set(stream, relay);
        relay.once('exit', () => this.streams.delete(stream));
        let options: unknown;
        try { options = JSON.parse(body.toString('utf8')); } catch { /* invalid opening is unresolved */ }
        const opening = typeof options === 'object' && options !== null && !Array.isArray(options) ? options : undefined;
        const registrationId = opening && 'registrationId' in opening ? opening.registrationId : undefined;
        const candidates = opening ? [...(sessionMcpRelayAcceptorsByScope.get(this.holderScope) ?? [])]
            .filter(registration => !('registrationId' in opening) || typeof registrationId === 'string'
                && registration.registrationId === registrationId) : [];
        const toolNameMaxLength = opening && 'toolNameMaxLength' in opening && typeof opening.toolNameMaxLength === 'number'
            ? opening.toolNameMaxLength : undefined;
        if (candidates.length === 1) candidates[0].acceptor(relay, toolNameMaxLength === undefined ? {} : { toolNameMaxLength });
        else {
            logger.debug('[SessionHolder] Session MCP relay closed: registration unresolved');
            relay.stdin.end();
        }
    }

    /** Credit only the contiguous prefix accepted by this attachment's output owner. */
    private acknowledgeDelivered(): void {
        const socket = this.socket;
        if (!socket || socket.destroyed) return;
        const credit = this.transcriptCredit;
        if (credit) {
            let next = credit.pending.get(credit.through + 1);
            while (next && next.unread.length === 0 && (!next.terminal || credit.terminalAccepted)) {
                credit.pending.delete(++credit.through);
                next = credit.pending.get(credit.through + 1);
            }
        } else if (this.stdoutStream.readableLength > 0 || this.stderrStream.readableLength > 0) return;
        const through = credit ? credit.through : this.deliveredSeq;
        if (through > this.acknowledgedSeq) {
            this.acknowledgedSeq = through;
            const ack = Buffer.alloc(8);
            ack.writeBigUInt64BE(BigInt(through));
            socket.write(encodeFrame('a', ack));
        }
        if (this.closed && through >= this.deliveredSeq && !socket.writableEnded) socket.end();
    }

    private sendFrame(kind: string, payload: Uint8Array, callback: (error?: Error | null) => void): void {
        const socket = this.socket;
        if (!socket && (!this.attachedOnce || this.reattaching) && !this.closed) {
            // Input written before the holder reported the Agent (the launch
            // preamble) is sent, in order, as soon as the client attaches.
            this.pendingFrames.push([kind, payload, callback]);
            return;
        }
        if (!socket && this.target && !this.closed && !this.exitSeen) {
            // A target channel whose reattach found no relay (the daemon was restarting): the runner's next use
            // attaches again through the relay the restarted daemon serves at the same address.
            this.pendingFrames.push([kind, payload, callback]);
            this.reattach().catch(error => logger.debug('[SessionHolder] Target reattach failed; Agent state unknown', { error: String(error) }));
            return;
        }
        if (!socket || socket.destroyed) {
            callback(Object.assign(new Error('Session holder is not attached'), { code: 'EPIPE' }));
            return;
        }
        socket.write(encodeFrame(kind, payload), (error) => callback(error ?? null));
    }

    /** The local holder can no longer deliver Agent output or status. */
    async observeLocalHolderEnd(): Promise<void> {
        // Wait for socket EOF to give the holder's final frames priority. A
        // detached client has already given custody to another attachment.
        if (this.socket || this.closed || this.streamsEnded || !this.attachmentLive) return;
        this.holderConnectionFailed = true;
        this.closed = true;
        if (!this.hasExitedAgent) {
            try {
                const birth = await this.agentBirth;
                if (birth) {
                    const result = await terminateProcessTree({ targets: [birth], tree: true, policy: 'kill' });
                    if (result.status !== 'complete') {
                        logger.warn('[SessionHolder] Agent tree cleanup after holder loss could not be verified', {
                            outcomes: result.outcomes.map(outcome => outcome.reason ?? outcome.outcome),
                        });
                    }
                } else if (this.pid !== undefined && isPidPresent(this.pid)) {
                    logger.warn('[SessionHolder] Agent birth could not be verified before holder loss');
                }
            } catch {
                logger.warn('[SessionHolder] Agent tree cleanup after holder loss failed');
            }
        }
        this.observeExit({ code: null, signal: null });
        this.observeStreamsClosed();
    }

    private observeExit(status: Readonly<{ code: number | null; signal: number | null }>): void {
        if (this.exitSeen) return;
        this.exitSeen = true;
        this.releaseAgentTree?.();
        const signal = signalNumberToName(status.signal);
        Object.defineProperty(this, 'exitCode', { value: status.code, writable: true, configurable: true });
        Object.defineProperty(this, 'signalCode', { value: signal, writable: true, configurable: true });
        this.emit('exit', status.code, signal);
    }

    private observeStreamsClosed(): void {
        if (this.streamsEnded) return;
        this.streamsEnded = true;
        let pending = 2;
        const done = () => {
            if (--pending > 0) return;
            this.closed = true;
            this.acknowledgeDelivered();
            this.emit('close', this.exitCode, this.signalCode);
        };
        this.stdoutStream.once('end', done);
        this.stderrStream.once('end', done);
        this.stdoutStream.push(null);
        this.stderrStream.push(null);
        // An adopted Agent may send its final stdout and EOF before ACP installs
        // the transcript reader. That reader owns the buffered bytes and starts flow.
        if (!this.transcriptCredit && this.stdoutStream.listenerCount('data') === 0) this.stdoutStream.resume();
        if (this.stderrStream.listenerCount('data') === 0) this.stderrStream.resume();
    }
}

function connectHolder(child: SessionHolderChild, onHello: (hello: SessionHolderHello) => void, onError: (error: Error) => void,
    pauseAfterHello = false): void {
    const channel = child.openChannel();
    if (child.target) {
        // A provider channel has no connect event: the holder's hello proves the attach.
        let helloSeen = false;
        const failed = (error?: Error) => { if (!helloSeen) onError(error ?? Object.assign(new Error('Session holder channel ended before attach'), { code: 'session_holder_failed' })); };
        channel.once('error', failed);
        channel.once('close', () => failed());
        child.attachSocket(channel, (hello) => { helloSeen = true; onHello(hello); }, pauseAfterHello);
        return;
    }
    channel.once('connect', () => {
        channel.off('error', onError);
        child.attachSocket(channel, onHello, pauseAfterHello);
    });
    channel.once('error', onError);
}

/** `serve --pty <cols>x<rows>` for a terminal-mode Agent. */
function holderTerminalArgs(launch: Pick<SessionHolderLaunch, 'terminal'>): string[] {
    if (!launch.terminal) return [];
    const size = (value: number) => Math.max(1, Math.min(0xffff, Math.trunc(value)));
    return ['--pty', `${size(launch.terminal.cols)}x${size(launch.terminal.rows)}`];
}

/**
 * Starts the holder, which starts the Agent. Emits `spawn` once the holder
 * reported the Agent's pid and the client is attached, or `error` with the
 * Agent's spawn failure.
 */
export function spawnSessionHolderChild(
    launch: SessionHolderLaunch & Readonly<{ role?: SessionHolderRole }>,
    spawnOptions: Omit<SpawnOptionsWithoutStdio, 'cwd' | 'env' | 'stdio' | 'detached'> = {},
): SessionHolderChild {
    if (launch.target) return spawnTargetSessionHolderChild(launch, launch.target);
    const holderArgs = ['serve', '--socket', launch.socketPath,
        ...(launch.windowsVerbatimArguments ? ['--windows-verbatim'] : []), ...holderTerminalArgs(launch), '--', launch.command, ...launch.args];
    // Windows: the holder outlives its runner as on Linux and macOS. The custody helper starts it
    // outside the runner's owner Job (whose cleanup terminates that Job), in a kill-on-close Job of
    // its own. Hosted Runs keep the launcher as the native ancestry witness for the
    // held provider. The holder's readiness line still arrives on stdout.
    const heldLaunchHelper = process.platform === 'win32' ? resolveProcessCustodySupportExecutable('win32') : null;
    if (process.platform === 'win32' && !heldLaunchHelper) {
        throw new PluginError({ code: 'session_holder_unavailable', retryable: false,
            message: 'The process-custody helper is missing from this Happier build; the Session holder cannot outlive its runner' });
    }
    const jobName = heldLaunchHelper ? sessionHolderWindowsJobName(launch.socketPath) : undefined;
    const windowsJob = heldLaunchHelper && jobName && launch.role !== 'primary' ? { executablePath: heldLaunchHelper, jobName } : undefined;
    const retainRunLauncher = windowsJob !== undefined
        && parseProcessOwnerTag(launch.env?.[PROCESS_OWNER_ENV_KEY])?.kind === 'run';
    const holder = heldLaunchHelper
        ? spawn(heldLaunchHelper, ['held-launch', `--job=${jobName}`,
            ...(retainRunLauncher ? ['--wait-for-holder'] : []), '--', launch.executablePath, ...holderArgs], {
            ...spawnOptions,
            ...(launch.cwd ? { cwd: launch.cwd } : {}),
            ...(launch.env ? { env: launch.env } : {}),
            detached: true,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
        })
        : spawn(launch.executablePath, holderArgs, {
        ...spawnOptions,
        ...(launch.cwd ? { cwd: launch.cwd } : {}),
        ...(launch.env ? { env: launch.env } : {}),
        // The holder outlives this runner by design.
        detached: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
    });
    let confirmJobLaunch: ((launched: boolean) => void) | undefined;
    const child = new SessionHolderChild(launch.socketPath, launch.role, undefined, windowsJob && {
        ...windowsJob,
        launched: new Promise<boolean>(resolve => {
            if (retainRunLauncher) confirmJobLaunch = resolve;
            else holder.once('exit', code => resolve(code === 0));
            holder.once('error', () => resolve(false));
        }),
    });
    child.holderPid = holder.pid;
    child.trackAgentTree();
    const sessionId = readHostedSessionScope()?.sessionId;
    let line = '';
    let settled = false;
    const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        child.abandonPendingInput(error);
        child.emit('error', error);
    };
    holder.once('error', fail);
    let launcherError = '';
    if (holder.stderr) {
        const diagnostics = createInterface({ input: holder.stderr });
        diagnostics.on('line', line => {
            if (retainRunLauncher && parseProcessCustodyHandshakeLine(line, windowsJob.jobName)) {
                confirmJobLaunch?.(true);
                return;
            }
            if (launcherError.length < 4096) launcherError += line + '\n';
        });
        diagnostics.once('close', () => confirmJobLaunch?.(false));
    }
    const ended = () => fail(Object.assign(new Error(`Session holder ended before the Agent started${launcherError ? `: ${launcherError.trim()}` : ''}`), { code: 'session_holder_failed' }));
    // Only the short-lived Windows launcher can exit successfully with the holder still starting.
    holder.once('exit', (code: number | null) => {
        if (!settled) {
            if (!heldLaunchHelper || retainRunLauncher || code !== 0) ended();
        } else if (!heldLaunchHelper) {
            void child.observeLocalHolderEnd();
        }
    });
    // The holder closes its stdout after the readiness line; only an end without one is a failure.
    let readinessReceived = false;
    holder.stdout.once('end', () => { if (!readinessReceived) ended(); });
    holder.stdout.setEncoding('utf8');
    holder.stdout.on('data', (chunk: string) => {
        if (settled) return;
        line += chunk;
        const end = line.indexOf('\n');
        if (end < 0) return;
        readinessReceived = true;
        const ready = JSON.parse(line.slice(0, end)) as { ready: boolean; agentPid?: number; holderPid?: number; code?: string; kind?: string; errno?: number | null; message?: string };
        if (!ready.ready || typeof ready.agentPid !== 'number') {
            fail(spawnFailureError(ready));
            return;
        }
        Object.defineProperty(child, 'pid', { value: ready.agentPid, writable: true, configurable: true });
        // The holder's own pid (the Windows launcher's pid is not the holder's).
        if (typeof ready.holderPid === 'number') child.holderPid = ready.holderPid;
        child.trackAgentTree();
        connectHolder(child, () => {
            if (settled) return;
            settled = true;
            holder.stdout.removeAllListeners('end');
            holder.stdout.destroy();
            // The retained launcher closes stderr after publishing custody. The
            // holder can report readiness before that independent acknowledgement.
            if (!retainRunLauncher) holder.stderr?.destroy();
            // The Windows launcher could not take the holder out of an enclosing Job: the Agent
            // runs and is held, but ends with that Job (not observable anywhere else).
            if (launcherError.includes('held-launch:')) logger.warn('[SessionHolder] Held Agent stays in an enclosing Job', { detail: launcherError.trim() });
            holder.unref();
            child.emit('spawn');
            reportHeldPrimaryAgent(child, sessionId);
        }, fail);
    });
    return child;
}

/**
 * Starts the holder inside a target through its provider. The holder
 * detaches from the launch (`nohup`, background), so the shell ends while it
 * keeps the Agent; its one readiness line comes back through a private FIFO. The
 * client then attaches over the target's provider channel.
 *
 * Environment: the target's own plus the target launch preparation's Agent
 * environment (`target.prepareLaunch`). `launch.env` never crosses: it is this
 * Machine's launch environment (its paths and credentials are not the target's).
 */
function spawnTargetSessionHolderChild(launch: SessionHolderLaunch & Readonly<{ role?: SessionHolderRole }>, target: SessionHolderTarget): SessionHolderChild {
    const child = new SessionHolderChild(launch.socketPath, launch.role, target);
    const scope = readHostedSessionScope();
    const sessionId = scope?.sessionId;
    const correlation = { sessionId };
    const holderDetails = { holderRole: launch.role ?? 'auxiliary' };
    let finishHolderStart: ReturnType<typeof startSessionLaunchPhase> | undefined;
    let finishHolderPhase: ReturnType<typeof startSessionLaunchPhase> | undefined;
    let finishRunnerBootstrap: ReturnType<typeof startSessionLaunchPhase> | undefined;
    let settled = false;
    const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        finishHolderPhase?.('failed', holderDetails);
        finishHolderStart?.('failed', holderDetails);
        finishRunnerBootstrap?.('failed', holderDetails);
        child.abandonPendingInput(error);
        child.emit('error', error);
    };
    const q = safeBashSingleQuote;
    const prepare = async () => {
        const prepareLaunch = target.prepareLaunch?.bind(target);
        const prepared = prepareLaunch
            ? await measureSessionLaunchPhase('guest_runner_payload', correlation, async () =>
                prepareLaunch({ command: launch.command, args: launch.args, ...(launch.cwd !== undefined ? { cwd: launch.cwd } : {}),
                    ...(launch.env ? { env: launch.env } : {}), ...(launch.requiredFiles ? { requiredFiles: launch.requiredFiles } : {}),
                    ...(launch.providerEnvironmentKeys ? { providerEnvironmentKeys: launch.providerEnvironmentKeys } : {}),
                    ...(launch.signal ? { signal: launch.signal } : {}) }))
            : { command: launch.command, args: launch.args, ...(launch.cwd !== undefined ? { cwd: launch.cwd } : {}), env: {} };
        const argv = [prepared.command, ...prepared.args];
        const ready = `${launch.socketPath}.ready`;
        const workingDirectory = prepared.cwd;
        const enterDirectory = workingDirectory
            ? `CDPATH= cd -- ${q(workingDirectory)} || { printf '%s\\n' ${q(JSON.stringify({
                ready: false, code: 'session_holder_failed', message: execWorkingDirectoryRefusalMessage(workingDirectory),
            }))}; exit 1; }`
            : null;
        const renderLaunch = (environmentSetup: string) => [
            ...(enterDirectory ? [enterDirectory] : []),
            'launch_umask=$(umask); umask 077', `rm -f ${q(ready)}`, `mkfifo ${q(ready)}`,
            // Every held Agent's Session MCP relays reach this Machine through its own holder (`--session-mcp`).
            // Only the readiness FIFO is private here: what the Agent writes keeps the target's own permissions.
            '(', 'umask "$launch_umask"; unset launch_umask', environmentSetup,
            `exec nohup ${[target.holderPath, 'serve', '--socket', launch.socketPath, '--session-mcp', ...holderTerminalArgs(launch), '--', ...argv].map(q).join(' ')}`,
            `) >${q(ready)} 2>/dev/null </dev/null &`,
            `head -n 1 ${q(ready)}`, `rm -f ${q(ready)}`].join('\n');
        launch.signal?.throwIfAborted();
        if (launch.role === 'primary' && scope && scope.runnerBootstrapStartedAt !== undefined) {
            finishRunnerBootstrap = startSessionLaunchPhase('runner_bootstrap_to_holder_hello', correlation, scope.runnerBootstrapStartedAt);
            const acknowledgement = scope.runnerDaemonReportAcknowledgedAt;
            if (acknowledgement && acknowledgement.sessionId === sessionId) {
                startSessionLaunchPhase('runner_daemon_ack_to_holder_start', correlation, acknowledgement.monotonicMs)('completed', holderDetails);
            }
            delete scope.runnerBootstrapStartedAt;
            delete scope.runnerDaemonReportAcknowledgedAt;
        }
        finishHolderStart = startSessionLaunchPhase('guest_holder_start', correlation);
        finishHolderPhase = startSessionLaunchPhase('guest_holder_process_ready', correlation);
        if (Object.keys(prepared.env).length === 0) return (await target.exec(renderLaunch(''))).stdout;
        return launchWithManagedChannelEnvironment({
            environment: prepared.env,
            renderLaunch, ...(launch.signal ? { signal: launch.signal } : {}),
            openChannel: argv => target.openChannel(argv) });
    };
    void prepare().then(stdout => {
        const line = stdout.split('\n')[0] ?? '';
        let readiness: { ready?: boolean; agentPid?: number; holderPid?: number; code?: string; kind?: string; errno?: number | null; message?: string };
        try { readiness = JSON.parse(line); } catch {
            fail(Object.assign(new Error('Session holder did not start in the target'), { code: 'session_holder_failed' }));
            return;
        }
        if (!readiness.ready || typeof readiness.agentPid !== 'number') {
            fail(spawnFailureError(readiness));
            return;
        }
        child.remoteAgentPid = readiness.agentPid;
        child.holderPid = readiness.holderPid;
        finishHolderPhase?.('completed', holderDetails);
        finishHolderPhase = startSessionLaunchPhase('guest_holder_hello', correlation);
        connectHolder(child, () => {
            if (settled) return;
            settled = true;
            finishHolderPhase?.('completed', holderDetails);
            finishHolderStart?.('completed', holderDetails);
            finishRunnerBootstrap?.('completed', holderDetails);
            child.emit('spawn');
            reportHeldPrimaryAgent(child, sessionId);
        }, fail);
    }, (error: unknown) => fail(error instanceof Error ? error : new Error(String(error))));
    return child;
}

/**
 * Attaches to an existing holder (a replacement runner adopting a running
 * Agent). The holder replays every output frame no previous client acknowledged.
 * Delivery waits for `resumeDelivery()`, so the adopter's listeners see the
 * replay and any exit that happened while no runner was attached.
 */
export function attachSessionHolderChild(socketPath: string, role: SessionHolderRole = 'auxiliary',
    expected?: Readonly<{ holderPid?: number; agentPid?: number }>): Promise<SessionHolderChild> {
    const child = new SessionHolderChild(socketPath, role);
    return new Promise((resolve, reject) => {
        const disconnected = () => reject(Object.assign(new Error('Session holder disconnected before attach'), { code: 'session_holder_failed' }));
        child.once('holderDisconnected', disconnected);
        connectHolder(child, (hello) => {
            child.off('holderDisconnected', disconnected);
            if (expected && !holderHelloMatches(hello, expected)) {
                child.detach();
                reject(Object.assign(new Error('Session holder identity does not match the recorded Agent'), { code: 'session_holder_identity_mismatch' }));
                return;
            }
            Object.defineProperty(child, 'pid', { value: hello.agentPid, writable: true, configurable: true });
            child.holderPid = hello.holderPid;
            child.adoptedMeta = hello.meta ?? null;
            child.trackAgentTree();
            resolve(child);
        }, reject, true);
    });
}

/** The runner exit owner released this local hold instead of handing it to a successor. */
export async function stopDetachedLocalSessionHolder(held: SessionHeldAgentV1): Promise<void> {
    if (held.relaySocketPath) return;
    await stopLocalSessionHolderAgent(held);
}

async function stopLocalSessionHolderAgent(input: Readonly<{ socketPath: string; holderPid?: number; agentPid?: number }>): Promise<boolean> {
    // The address comes from a hand-off or a record: attach only where this Machine places holder sockets.
    if (!isSessionHolderSocketPath(input.socketPath)) {
        logger.warn('[SessionHolder] Agent holder address outside its placement left untouched');
        return false;
    }
    if (input.holderPid !== undefined && !isPidPresent(input.holderPid)) return true;
    const held = await attachSessionHolderChild(input.socketPath, 'primary', input).catch((error: NodeJS.ErrnoException) => {
        logger.warn('[SessionHolder] Agent holder unreachable for its release', { code: error.code ?? 'unknown' });
        return null;
    });
    if (!held) return false;
    try {
        const drained = new Promise<boolean>(resolve => {
            held.once('close', () => resolve(true));
            held.once('holderDisconnected', () => resolve(false));
        });
        // This is explicit disposal of a hold with no successor. Consume the
        // remaining pipes so the holder can leave after its final credit.
        held.stdout?.resume();
        held.stderr?.resume();
        held.resumeDelivery();
        if (!held.hasExitedAgent) {
            const reply = await held.request({ op: 'signal', signal: 'KILL' });
            if (reply.ok !== true && !held.hasExitedAgent) {
                logger.warn('[SessionHolder] Agent holder could not stop its Agent');
                held.detach();
                return false;
            }
        }
        if (await drained) return true; // The child ends its channel after writing final credit.
        logger.warn('[SessionHolder] Agent holder disconnected before its streams closed');
        return false;
    } catch (error) {
        held.detach();
        throw error;
    }
}

/**
 * A workspace-operations client of a held Session (file ops, Git, search, watches,
 * terminals): any number may attach at `<socket>.ops` beside the one Agent-control
 * client, so workspace work neither depends on nor routes through the runner. The
 * holder refuses the Agent's stdio, process and state ops on this socket.
 */
/**
 * A workspace client usable at once: requests queue until it reaches the holder;
 * if it cannot (no holder yet, holder gone) they fail and `holderConnectionFailed` is set.
 */
export function openSessionHolderWorkspaceClient(socketPath: string, target?: SessionHolderTarget): SessionHolderChild {
    const client = new SessionHolderChild(`${socketPath}.ops`, 'auxiliary', target);
    connectHolder(client, (hello) => { client.holderPid = hello.holderPid; }, (error) => {
        client.holderConnectionFailed = true;
        client.abandonPendingInput(target ? workspaceHolderUnavailable(error) : error);
    });
    return client;
}

export function attachSessionHolderWorkspaceClient(socketPath: string, target?: SessionHolderTarget): Promise<SessionHolderChild> {
    const client = new SessionHolderChild(`${socketPath}.ops`, 'auxiliary', target);
    return new Promise((resolve, reject) => {
        connectHolder(client, (hello) => {
            client.holderPid = hello.holderPid;
            resolve(client);
        }, reject);
    });
}

/** Existing holder frames over one admitted provider pipe, before an Agent exists. */
export function openSessionHolderWorkspaceChannel(channel: Duplex, onReady?: (client: SessionHolderChild) => void): SessionHolderChild {
    const client = new SessionHolderChild('workspace-stdio');
    client.attachWorkspaceChannel(channel, hello => {
        client.holderPid = hello.holderPid;
        onReady?.(client);
    });
    return client;
}

export function attachSessionHolderWorkspaceChannel(channel: Duplex): Promise<SessionHolderChild> {
    return new Promise((resolve, reject) => {
        const failed = () => reject(new PluginError({ code: readManagedWorkspaceFailureCode(channel.errored) ?? 'agent_cli_target_unavailable',
            message: 'The Session target workspace channel is unavailable', retryable: false }));
        channel.once('error', failed);
        channel.once('close', failed);
        openSessionHolderWorkspaceChannel(channel, client => {
            channel.removeListener('error', failed);
            channel.removeListener('close', failed);
            resolve(client);
        });
    });
}

/**
 * Daemon-side check before sparing a crashed runner's Agent: the holder at this
 * address is the recorded one and its client stored adopt state. An exited
 * Agent can still have an outstanding tail to drain. Attaching as a probe
 * acknowledges nothing, so the replay stays for the adopter.
 */
export function probeAdoptableSessionHolder(held: SessionHeldAgentV1,
    options?: Readonly<{ acceptExitedTail?: boolean }>): Promise<boolean> {
    if (!isSessionHolderSocketPath(held.socketPath) || !isPidPresent(held.holderPid)) return Promise.resolve(false);
    if (!options?.acceptExitedTail && !isPidPresent(held.agentPid)) return Promise.resolve(false);
    return readAdoptableHolderHello(connect(held.socketPath), held,
        hello => (options?.acceptExitedTail === true && hello.exit != null)
            || (hello.exit == null && isPidPresent(held.agentPid)));
}

function holderHelloMatches(hello: SessionHolderHello, expected: Readonly<{ holderPid?: number; agentPid?: number }>): boolean {
    return (expected.holderPid === undefined || hello.holderPid === expected.holderPid)
        && (expected.agentPid === undefined || hello.agentPid === expected.agentPid);
}

/**
 * The adoptable check over an attach channel (a local socket, or a target's
 * provider channel running `holder attach`): the hello names the recorded
 * holder and Agent and carries the stored primary adopt state. Reads the hello
 * only, so the replay stays for the adopter; the channel is closed after.
 */
export function readAdoptableHolderHello(channel: Duplex, held: SessionHeldAgentV1,
    acceptsAgent?: (hello: SessionHolderHello) => boolean): Promise<boolean> {
    return new Promise((resolve) => {
        const frameBuffer = new HolderFrameBuffer();
        let settled = false;
        const finish = (adoptable: boolean) => { if (settled) return; settled = true; channel.destroy(); resolve(adoptable); };
        channel.once('error', () => finish(false));
        channel.once('close', () => finish(false));
        channel.on('data', (data: Buffer) => {
            if (settled) return;
            frameBuffer.push(data);
            const frame = frameBuffer.takeFrame();
            if (!frame) return;
            if (frame.kind !== 'H') return finish(false);
            try {
                const hello = JSON.parse(frame.payload.toString('utf8')) as SessionHolderHello;
                const meta = hello.meta as { role?: unknown } | null | undefined;
                finish(holderHelloMatches(hello, held) && meta?.role === 'primary'
                    && acceptsAgent?.(hello) !== false);
            } catch {
                finish(false);
            }
        });
    });
}

/**
 * The launch-owner form of adopt, shaped like `spawnSessionHolderChild`: the
 * child is returned at once and emits `spawn` once attached (pid and stored
 * state known) or `error` when the holder is gone. Input written earlier is sent
 * first after attach; the replay is delivered after the caller's listeners exist.
 */
export function adoptSessionHolderChild(launch: Readonly<{ socketPath: string; role: SessionHolderRole; turnId?: string; target?: SessionHolderTarget;
    expected?: Readonly<{ holderPid: number; agentPid: number }> }>): SessionHolderChild {
    const child = new SessionHolderChild(launch.socketPath, launch.role, launch.target);
    const environment = sessionProcessEnvironment();
    const sessionId = readHostedSessionScope()?.sessionId;
    connectHolder(child, (hello) => {
        if (launch.expected && !holderHelloMatches(hello, launch.expected)) {
            child.detach();
            const error = Object.assign(new Error('Session holder identity does not match the recorded Agent'),
                { code: 'session_holder_identity_mismatch', syscall: 'spawn' });
            child.abandonPendingInput(error);
            child.emit('error', error);
            return;
        }
        // A target's pids are not this Machine's: the held target Agent has no local pid.
        if (launch.target) child.remoteAgentPid = hello.agentPid;
        else Object.defineProperty(child, 'pid', { value: hello.agentPid, writable: true, configurable: true });
        child.holderPid = hello.holderPid;
        child.adoptedMeta = hello.meta ?? null;
        child.trackAgentTree();
        // Only an Agent that is really adopted carries the previous runner's turn.
        if (launch.turnId) environment[SESSION_HOLDER_ADOPTED_TURN_ENV_KEY] = launch.turnId;
        child.emit('spawn');
        // The respawned runner now holds the Agent: the daemon records it again.
        reportHeldPrimaryAgent(child, sessionId);
    }, (error) => {
        child.abandonPendingInput(error);
        child.emit('error', Object.assign(error, { syscall: 'spawn' }));
    }, true);
    return child;
}
