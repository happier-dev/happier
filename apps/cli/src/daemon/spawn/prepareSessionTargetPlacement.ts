import { createHash } from 'node:crypto';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { projectSessionRuntimeFailureCause } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { createReadStream } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, posix, relative, sep } from 'node:path';
import { Readable } from 'node:stream';
import { text as readStreamText } from 'node:stream/consumers';
import { pipeline } from 'node:stream/promises';
import { create as createTar } from 'tar';
import type { ManagedSessionTarget, ManagedSessionTargetRequest } from '@/machines/managed/acquire';
import { writeManagedChannelFile } from '@/machines/managed/channelFileDelivery';
import { execWithManagedChannelEnvironment } from '@/machines/managed/channelEnvironmentDelivery';
import { canAgentCliRunInSessionTarget, installAgentCliForTarget, planAgentCliInstallForRuntime, type AgentCliRuntimeDescriptor } from '@happier-dev/cli-common/agents';
import { REMOTE_SHA256_FILE_FUNCTION, safeBashSingleQuote } from '@happier-dev/cli-common/ssh';
import { readExecutablePlatform } from '@happier-dev/cli-common/process';
import { readAgentSessionCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/composition/executableTypes';
import type { ProviderLaunchResourceScope } from '@/providers/lifecycle/resourceScope';
import { SPAWN_SESSION_ERROR_CODES, type SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { createSessionHolderSocketPath, isSessionHolderSocketPath, readAdoptableHolderHello, type SessionHeldAgentV1 } from '@/subprocess/supervision/sessionHolder';
import { readSessionTargetHolderArtifacts } from '@/subprocess/supervision/sessionHolderTargetArtifacts';
import { assertSessionTargetWorkspaceUnambiguous, createTargetHolderSocketPath, serveSessionTargetRelay, type ControllerSessionWorkspace, type SessionTargetLaunch, type SessionTargetPlacement } from '@/subprocess/supervision/sessionTargetRelay';
import { logger } from '@/ui/logger';
import { measureSessionLaunchPhase } from '@/session/creation/sessionLaunchTiming';
import type { TrackedSession } from '@/daemon/types';
import { runWithAdmittedScmRequesterCredentials, type ScmRequesterConnectedAccounts } from '@/scm/accountScope';
import type { ScmBackendRegistry } from '@/scm/registry';
import type { ActionOperationProgressUpdate } from '@/daemon/actionOperations/actionOperationTypes';
import type { SessionProjectFilesSourceV1 } from '@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1';
import type { ResolvedSessionProjectFilesV1 as SessionProjectFilesV1 } from '@happier-dev/protocol/machines/machineIsolationV1';
import type { WorkspaceManifest } from '@happier-dev/protocol/workspaces/manifestSchema';
import type { WorkspaceContentPolicyV1 } from '@happier-dev/protocol';
import type { WorkspaceAddressV1, WorkspaceAddressV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { registerManagedWorkspaceTarget, registerSessionTargetWorkspace } from '@/daemon/sessions/sessionTargetWorkspaces';
import { normalizeScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { summarizeScmChanges } from '@happier-dev/protocol/scm';
import type { SessionRetainedCopyFactV1 } from '@happier-dev/protocol/sessions/creation/sessionRetainedCopyV1';
import type { SessionRetainedCopyLookupResultV1 } from '@happier-dev/protocol/sessions/creation/sessionRetainedCopyLookupV1';
import { notRepositoryResponse, runScmRoute } from '@/scm/rpc/dispatch';
import type { ScmBackend } from '@/scm/types';
import { runWithHolderWorkspaceSource } from '@/workspaces/source/holderWorkspaceSource';
import { currentWorkspaceSource, runWithWorkspaceSource, type WorkspaceSource } from '@/workspaces/source/workspaceSource';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';

export type OpenManagedSessionTarget = (request: ManagedSessionTargetRequest) => Promise<ManagedSessionTarget>;

export function resolveRetainedCopyPath(input: Readonly<{
    home: string;
    requesterAccountId: string;
    sourceWorkspace: WorkspaceAddressV2;
}>): string {
    const machineId = 'machineId' in input.sourceWorkspace
        ? input.sourceWorkspace.machineId : input.sourceWorkspace.controller.machineId;
    const sourceRoot = JSON.stringify([input.sourceWorkspace.serverId, machineId, input.sourceWorkspace.rootPath]);
    const key = JSON.stringify([input.requesterAccountId, sourceRoot]);
    return posix.join(input.home, '.happier', 'workspaces', createHash('sha256').update(key).digest('hex'));
}

/** Target acquisition/material delivery refused before any runner exists. */
export function projectSessionTargetLaunchFailure(error?: unknown): Extract<SpawnSessionResult, { type: 'error' }> {
    const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
        ? error.code : 'managed_target_unavailable';
    const failure = normalizeActionExecutorThrownError(error, 'session.target.prepare');
    const cause = projectSessionRuntimeFailureCause(error, 'client_start', 'session.target.prepare');
    const message = failure.errorCode === code ? failure.error : code;
    return { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
        errorMessage: message, errorDetail: { kind: 'launch_error', code, message,
            ...(cause ? { failureCause: { ...cause, ...(failure.requestId ? { requestId: failure.requestId } : {}) } } : {}) } };
}

export async function admitControllerSessionWorkspace(input: Readonly<{
    workspace: Readonly<{ managedId: string; rootPath: string }>;
    target?: Readonly<{ managedId: string; workspaceRoot: string }>;
    resolveToolPolicy(): Promise<ControllerSessionWorkspace['toolPolicy'] | undefined>;
}>): Promise<Readonly<{ ok: true; workspace: ControllerSessionWorkspace }>
    | Readonly<{ ok: false; result: Extract<SpawnSessionResult, { type: 'error' }> }>> {
    const { workspace, target } = input;
    if (!target || workspace.managedId !== target.managedId || workspace.rootPath !== target.workspaceRoot) {
        return { ok: false, result: projectSessionTargetLaunchFailure() };
    }
    const toolPolicy = posix.isAbsolute(workspace.rootPath) ? await input.resolveToolPolicy() : undefined;
    if (!toolPolicy) {
        return { ok: false, result: projectSessionTargetLaunchFailure(
            refusal('controller_workspace_agent_unavailable', 'Controller Agent workspace tools are unavailable'),
        ) };
    }
    return { ok: true, workspace: { rootPath: workspace.rootPath, toolPolicy } };
}

/**
 * Spawn step for a Session placed on a managed target (no daemon inside it):
 * the target's custody stays with this daemon (the managed driver), the runner
 * gets only the relay address in its placement. A refused/failed spawn ends the
 * placement at once; a launched Session's placement ends when its runner has
 * exited (also when a Stop retired the launch resources first: the runner stops
 * its target Agents through their holders over this relay). Its end runs the
 * `onSessionEnd` steps, then the authority, every channel and the relay end.
 */
export async function prepareSessionTargetPlacement(input: Readonly<{
    request: Readonly<{ managedId: string }>;
    controllerWorkspace?: ControllerSessionWorkspace;
    /** Stable for this spawn (the tracking key / nonce); names the authority. */
    sessionKey: string;
    committedSessionId?: ManagedSessionTargetRequest['committedSessionId'];
    committedRunId?: ManagedSessionTargetRequest['committedRunId'];
    requesterAccountId: string | null;
    holderVersion: string;
    openManagedSessionTarget?: OpenManagedSessionTarget;
    operation?: ManagedSessionTargetRequest['operation'];
    launchResourceScope: ProviderLaunchResourceScope;
    /** The Session runner's pid once launched (the relay admits only that process); `null` before. */
    readTrustedCallerPid(): number | null;
    socketPath?: string;
    /** A respawn adopting the crashed runner's held primary Agent: its holder's address in the target. */
    primarySocketPath?: string;
    /** Settles once the Session's runner process has exited (the tracked Session ended). */
    runnerExit: Promise<void>;
}>): Promise<Readonly<{ ok: true; placement: SessionTargetPlacement; target: ManagedSessionTarget; signal: AbortSignal;
    /** The Session's plain target key (names its guest directory and authority). */
    sessionKey: string;
    requesterAccountId: string;
    /** A step of the Session's end in the target, run (latest first) while the target authority is still live. */
    onSessionEnd(step: () => Promise<void>): void }> | Readonly<{ ok: false; result: Extract<SpawnSessionResult, { type: 'error' }> }>> {
    const sessionKey = plainSessionTargetKey(input.sessionKey);
    const refused = (error?: unknown) => ({ ok: false as const, result: projectSessionTargetLaunchFailure(error) });
    const { controllerWorkspace } = input;
    if (!input.openManagedSessionTarget || !input.requesterAccountId) return refused();
    const lifetime = new AbortController();
    const endSteps: Array<() => Promise<void>> = [];
    let ending: Promise<void> | undefined;
    const end = () => ending ??= (async () => {
        for (const step of [...endSteps].reverse()) {
            await step().catch((error: unknown) => logger.warn('[DAEMON RUN] Session target end step failed',
                { code: (error as { code?: unknown })?.code ?? 'session_target_unavailable' }));
        }
        lifetime.abort();
    })();
    input.launchResourceScope.register({ onFailure: end,
        // A Stop retires launch resources before it signals the runner, and the runner stops its Agents through
        // their holders over this relay (no target pid is local): the authority ends once the runner has exited.
        onExit: () => { void input.runnerExit.then(end); } });
    try {
        const target = await input.openManagedSessionTarget({ managedId: input.request.managedId, sessionId: sessionKey,
            ...(input.committedRunId ? { committedRunId: input.committedRunId }
                : input.committedSessionId ? { committedSessionId: input.committedSessionId } : {}),
            requesterAccountId: input.requesterAccountId, lifetime: lifetime.signal,
            ...(input.operation ? { operation: input.operation } : {}),
            holder: { version: input.holderVersion, resolveArtifacts: readSessionTargetHolderArtifacts } });
        const relay = await serveSessionTargetRelay({ operations: target, lifetime: lifetime.signal, readTrustedCallerPid: input.readTrustedCallerPid,
            ...(controllerWorkspace ? { workspaceOnly: { holderPath: target.holderPath, rootPath: controllerWorkspace.rootPath } } : {}),
            socketPath: input.socketPath ?? createSessionHolderSocketPath() });
        return { ok: true, target, signal: lifetime.signal, sessionKey, requesterAccountId: input.requesterAccountId,
            onSessionEnd: step => { endSteps.push(step); }, placement: { id: target.id, holderPath: target.holderPath, helperPath: target.helperPath,
            socketDirectory: target.socketDirectory, relaySocketPath: relay.socketPath,
            ...(controllerWorkspace ? { controllerWorkspace } : { primarySocketPath: input.primarySocketPath ?? createTargetHolderSocketPath(target) }) } };
    } catch (error) {
        lifetime.abort();
        return refused(error);
    }
}

/**
 * When a placed Session's runner has exited, so its target may end (a Stop retires
 * launch resources before it signals the runner, which stops its Agents through the
 * target). A Session in the daemon's session host has no process of its own: its end
 * is the host's end of that Session (`hostedSession.observed`). A runner process: its
 * `exit`. Without either (a runner this daemon only observes) the exit is already
 * the caller's fact.
 */
export function observeSessionTargetRunnerExit(runner: Readonly<Pick<TrackedSession, 'childProcess' | 'hostedSession'>>): Promise<void> {
    if (runner.hostedSession) return runner.hostedSession.observed;
    const child = runner.childProcess;
    if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
    return new Promise(resolve => { child.once('exit', () => resolve()); });
}

/**
 * Spawn keys are a nonce, a Session id or an Action's stable nonce
 * (`session.spawn_new.creation:<hash>`); a guest directory name takes a plain
 * key: kept when already plain, otherwise its sha256 (stable per spawn key).
 */
function plainSessionTargetKey(key: string): string {
    return /^[A-Za-z0-9._-]+$/u.test(key) && key !== '.' && key !== '..' ? key : createHash('sha256').update(key).digest('hex').slice(0, 32);
}

function refusal(code: string, message: string): Error {
    return Object.assign(new Error(message, { cause: { ok: false, errorCode: code, error: message } }), { code });
}

function isWithin(root: string, path: string): string | null {
    const rest = relative(root, path);
    return rest === '' || (rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest)) ? rest : null;
}

async function listDeclaredCredentialFiles(root: string, secretEntries: readonly string[]): Promise<string[]> {
    const declared = new Set(secretEntries);
    const ancestors = new Set<string>();
    for (const entry of declared) {
        const segments = entry.split('/');
        if (segments.some(segment => !segment || segment === '.' || segment === '..' || (sep !== '/' && segment.includes(sep)))) continue;
        let parent = '';
        for (const segment of segments.slice(0, -1)) {
            parent = parent ? `${parent}/${segment}` : segment;
            ancestors.add(parent);
        }
    }

    const files: string[] = [];
    async function visit(prefix: string, included: boolean): Promise<void> {
        // Match actual directory-entry names so case and filesystem aliases cannot select other files.
        for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
            const path = prefix ? `${prefix}/${entry.name}` : entry.name;
            const selected = included || declared.has(path);
            if (!selected && !ancestors.has(path)) continue;
            if (entry.isDirectory()) await visit(path, selected);
            else if (selected && entry.isFile()) files.push(path);
            // Links and special files are not part of an Agent home a target can use; never followed.
        }
    }
    await visit('', false);
    return files;
}

/** Session keys this daemon is placing or running on targets (their guest directories are never swept). */
const activeSessionTargetKeys = new Set<string>();

/** Removes Session directories no Agent holds (`.live` lock free) and this daemon is not placing. */
function sweepEndedSessionsCommand(sessions: string, helperPath: string): string {
    const q = safeBashSingleQuote;
    const keep = [...activeSessionTargetKeys].map(key => ` ${key} `).join('');
    return `cd ${q(sessions)} 2>/dev/null || exit 0; for d in */; do k=\${d%/}; case ${q(keep)} in *" $k "*) continue;; esac; `
        + `if ${q(helperPath)} file-lock -n -x "$k/.live" -- true 2>/dev/null; then rm -rf -- "$k"; fi; done; exit 0`;
}

type SessionTargetAuthorityRequest = Readonly<{
    request: Readonly<{ managedId: string }>;
    sessionKey: string;
    committedSessionId?: ManagedSessionTargetRequest['committedSessionId'];
    requesterAccountId: string | null;
    holderVersion: string;
    openManagedSessionTarget?: OpenManagedSessionTarget;
}>;

/** A Session authority of the daemon's own for a placed Session it did not place (reattached or crashed runner). */
function openSessionTargetAuthority(input: SessionTargetAuthorityRequest, lifetime: AbortSignal): Promise<ManagedSessionTarget> | null {
    if (!input.openManagedSessionTarget || !input.requesterAccountId) return null;
    return input.openManagedSessionTarget({ managedId: input.request.managedId, sessionId: input.sessionKey,
        ...(input.committedSessionId ? { committedSessionId: input.committedSessionId } : {}),
        requesterAccountId: input.requesterAccountId, lifetime,
        holder: { version: input.holderVersion, resolveArtifacts: readSessionTargetHolderArtifacts } });
}

/**
 * After a daemon restart, a reattached placed Session's runner still lives but
 * its relay ended with the previous daemon: the relay is served again at the
 * address the runner's placement names (one this Machine's holder directory
 * hands out), admitting only that runner, under a Session authority of this
 * daemon's own. Returns its release (authority, channels and socket end), or
 * `null` when the target cannot be reached (the caller keeps today's end of the
 * stranded Agent at the runner's exit).
 */
export async function restoreSessionTargetRelay(input: SessionTargetAuthorityRequest & Readonly<{
    socketPath: string;
    readTrustedCallerPid(): number | null;
    onRestored?(target: ManagedSessionTarget): void;
    controllerWorkspace?: Parameters<typeof registerManagedWorkspaceTarget>[0]['workspace'];
    workspace?: Readonly<{ sessionId: string; primarySocketPath: string;
        roots: Readonly<{ hostRoot: string; targetRoot: string }>;
        readBaseline?(signal: AbortSignal): Promise<WorkspaceManifest | null> }>;
}>): Promise<(() => void) | null> {
    if (!isSessionHolderSocketPath(input.socketPath)) return null;
    const lifetime = new AbortController();
    try {
        const target = await openSessionTargetAuthority(input, lifetime.signal);
        if (!target) return null;
        const controllerWorkspace = input.controllerWorkspace;
        await serveSessionTargetRelay({ operations: target, lifetime: lifetime.signal, readTrustedCallerPid: input.readTrustedCallerPid,
            socketPath: input.socketPath, reclaimStaleUnixSocket: true, ...(controllerWorkspace
                ? { workspaceOnly: { holderPath: target.holderPath, rootPath: controllerWorkspace.rootPath } } : {}) });
        if (controllerWorkspace && input.requesterAccountId) {
            registerManagedWorkspaceTarget({ workspace: controllerWorkspace, requesterAccountId: input.requesterAccountId, target });
        }
        if (input.workspace) {
            const { sessionId, primarySocketPath, roots, readBaseline } = input.workspace;
            const baseline = await readBaseline?.(lifetime.signal);
            registerSessionTargetWorkspace({ sessionId, lifetime: lifetime.signal, primarySocketPath,
                target: { id: target.id, lifetime: target.lifetime, holderPath: target.holderPath, helperPath: target.helperPath, socketDirectory: target.socketDirectory,
                    exec: command => target.exec(command, lifetime.signal), openChannel: argv => target.openChannel(argv, lifetime.signal) },
                workspace: roots,
                ...(baseline ? { baseline } : {}) });
        }
        input.onRestored?.(target);
        return () => lifetime.abort();
    } catch (error) {
        lifetime.abort();
        logger.warn('[DAEMON RUN] Session target relay could not be served again', { code: (error as { code?: unknown })?.code ?? 'session_target_unavailable' });
        return null;
    }
}

/**
 * A crashed runner's held primary Agent of a placed Session (its pids are the
 * target's): probed for adoption, or ended when the respawn gives up, under a
 * short Session authority of its own (the crashed runner's ended with it).
 * Ending signals the Agent's process group and its holder in the target, then
 * sweeps the Session directories no Agent holds any more.
 */
export async function reachHeldTargetAgent(input: SessionTargetAuthorityRequest & Readonly<{
    held: SessionHeldAgentV1;
    action: 'probe' | 'end';
}>): Promise<boolean> {
    const lifetime = new AbortController();
    try {
        const target = await openSessionTargetAuthority(input, lifetime.signal);
        if (!target) return false;
        if (input.action === 'probe') {
            return await readAdoptableHolderHello(target.openChannel([target.holderPath, 'attach', '--socket', input.held.socketPath], lifetime.signal), input.held);
        }
        const { agentPid, holderPid } = input.held;
        await target.exec(`kill -TERM -- -${agentPid} 2>/dev/null; kill -TERM ${agentPid} ${holderPid} 2>/dev/null; `
            + sweepEndedSessionsCommand(posix.join(target.home, '.happier', 'sessions'), target.helperPath), lifetime.signal);
        return true;
    } catch {
        return false;
    } finally {
        lifetime.abort();
    }
}

type StatCachedHostDigest = Readonly<{
    dev: number;
    ino: number;
    size: number;
    mtimeMs: number;
    ctimeMs: number;
    digest: string;
}>;

const HOST_DIGEST_CACHE_MAX = 256;
const hostFileDigestCache = new Map<string, StatCachedHostDigest>();

async function hashFileWithStat(path: string, signal: AbortSignal): Promise<Readonly<{ digest: string; size: number }>> {
    signal.throwIfAborted();
    const info = await stat(path);
    const cached = hostFileDigestCache.get(path);
    if (
        cached
        && cached.dev === info.dev
        && cached.ino === info.ino
        && cached.size === info.size
        && cached.mtimeMs === info.mtimeMs
        && cached.ctimeMs === info.ctimeMs
    ) {
        return { digest: cached.digest, size: info.size };
    }
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path, { signal })) hash.update(chunk as Buffer);
    const digest = hash.digest('hex');
    if (hostFileDigestCache.size >= HOST_DIGEST_CACHE_MAX && !hostFileDigestCache.has(path)) {
        const oldest = hostFileDigestCache.keys().next().value;
        if (oldest !== undefined) hostFileDigestCache.delete(oldest);
    }
    hostFileDigestCache.set(path, {
        dev: info.dev,
        ino: info.ino,
        size: info.size,
        mtimeMs: info.mtimeMs,
        ctimeMs: info.ctimeMs,
        digest,
    });
    return { digest, size: info.size };
}

/**
 * The launch step for a Session placed on a target (ONE-DAEMON-SANDBOXES: the
 * one explicit exception to "no credentials inside"): only this Session's own
 * Agent credentials cross, never Happier auth or Account keys, and only for the
 * Session's life.
 * - Credentials: only the entries the provider owner declares as its auth
 *   material (`authIsolation.secretEntries` of its native-home descriptor: paths
 *   relative to the native home, a file or a credential directory, e.g. Muse's
 *   `muse/auth.json`, Codex's `accounts`) are copied from the Session's materialized Agent home to
 *   `~/.happier/sessions/<key>/agent-home`; config, hooks, MCP settings and
 *   plugins never cross. Runner env entries pointing into that home are
 *   rewritten there. Selected Provider/materializer environment names accompany
 *   placement; admitted values cross only through the private stdin file publisher.
 * - Lifetime: the guest directory is removed by a Session-end step of the
 *   placement (it runs before the authority ends). Leftovers of Sessions that ended without
 *   cleanup (daemon crash) are swept when a later Session is placed: a directory
 *   is stale when no Agent holds its `.live` lock (held shared by every
 *   Agent of the Session for its life) and this daemon is not placing it.
 * - Agent CLI: placed when it is a native executable for the target's OS and arch, once per
 *   content digest (`~/.happier/agent-cli/<sha256>/`, shared by Sessions),
 *   streamed through the provider channel and verified in the guest with the
 *   digests computed here from the bytes sent. The guest's SHA-256 utility
 *   checks transport only: the guest user can replace files it owns.
 *   Otherwise, when the Agent's CLI ships as a GitHub release (catalog
 *   `github_release_binary`), the release for the target's platform and
 *   architecture is staged on this Machine by the install owner
 *   (`installAgentCliForTarget`: same asset declaration, digest-verified
 *   download and promotion as this Machine's managed install, under
 *   `tools/targets/<os>-<arch>/`, once per Machine) and every declared file of
 *   it is placed the same way. Otherwise (a launcher script, no release for
 *   it) the provider's own install recipe (`planAgentCliInstallForRuntime`)
 *   runs in the target as its user, once per target, with this Session's
 *   delivered credential environment (vendor installers that download with the
 *   login, e.g. Muse, need it); the installed CLI is found in the provider's
 *   declared user bin directories.
 * - A request-auth materialization (a loopback proxy on this Machine) cannot be
 *   reached from a target: typed refusal.
 */
export async function deliverSessionTargetLaunch(input: Readonly<{
    target: Pick<ManagedSessionTarget, 'id' | 'holderPath' | 'home' | 'platform' | 'helperPath' | 'exec' | 'putFile' | 'openChannel' | 'agentEnvironment'> & Partial<Pick<ManagedSessionTarget, 'lifetime' | 'transportKind' | 'repositoryCacheRoot'>>;
    sessionKey: string;
    sessionId?: string;
    runnerEnvironment: Readonly<Record<string, string>>;
    providerEnvironmentKeys?: readonly string[];
    materializedRoot: string | null;
    requestAuthMaterializedRoot: string | null;
    agentCommand: string | null;
    /** The Agent's own program when a script runtime starts it; otherwise `agentCommand` is that program. */
    agentProgram?: string | null;
    /**
     * The Session's Agent in the spawn's leased runtime catalog: its declared auth entries (required when a home is
     * materialized) and its CLI descriptor (the install recipe when this Machine's CLI cannot run in the target).
     */
    agent: Readonly<{ id: string; catalog: SessionTargetAgentCatalog }> | null;
    workspace: Readonly<{ hostRoot: string; targetRoot: string }>;
    /** The admitted Project files choice; absent selection means Copy once. */
    projectFiles?: Readonly<{ selection?: SessionProjectFilesV1; activeServerDir: string; requesterAccountId: string;
        /** The copy this Session was given at its creation. It holds the person's work, so a reopened Session goes on there. */
        retainedCopyRoot?: string;
        /** The origin recorded for that exact retained checkout. */
        retainedCopyOrigin?: WorkspaceAddressV2;
        /** The Git checkout this Session recorded in this target. It holds the person's work, so a reopened Session goes on there. */
        retainedGitCheckoutPath?: string;
        resolveScmRegistry?(signal: AbortSignal): Promise<ScmBackendRegistry>;
        /** Set for a start of somebody else than the installed Account: only their own accounts sign in to the repository. */
        requesterScmAccounts?: ScmRequesterConnectedAccounts | null;
        acquireGitHubAppCloneToken?: (selection: NonNullable<Extract<SessionProjectFilesV1, { kind: 'git_clone' }>['gitHubApp']>, signal: AbortSignal) => Promise<string>;
        onProgress?(progress: ActionOperationProgressUpdate): void;
        projectFilesSource?: SessionProjectFilesSourceV1;
        projectFilesSourceWorkspace?: WorkspaceAddressV1;
        prepareSource?(input: Readonly<{ sourceWorkspace: WorkspaceAddressV1; targetRootPath: string; contentPolicy?: WorkspaceContentPolicyV1; signal: AbortSignal }>):
            Promise<Readonly<{ targetRootPath: string; baseline: WorkspaceManifest | null; targetWorkspace?: WorkspaceAddressV2;
                contentPolicyDigest?: WorkspaceContentPolicyV1['policyDigest'] }>>;
        /** null is settled without a manifest; undefined permits retained-baseline recovery. */
        onWorkspaceSeed?(baseline: WorkspaceManifest | null | undefined, targetWorkspace?: WorkspaceAddressV2,
            contentPolicyDigest?: WorkspaceContentPolicyV1['policyDigest']): void;
        onManagedGitCheckout?(checkoutPath: string): void;
        prepareSync?(input: Readonly<{ sourceRootPath: string; targetRootPath: string; contentPolicy?: WorkspaceContentPolicyV1;
            mode: Extract<SessionProjectFilesV1, { kind: 'sync' }>['mode']; signal: AbortSignal }>): Promise<Readonly<{
                relationshipId: string; targetWorkspace?: WorkspaceAddressV2; contentPolicyDigest?: WorkspaceContentPolicyV1['policyDigest'] }>> }>;
    /** The placement's Session-end steps (`prepareSessionTargetPlacement`). */
    onSessionEnd(step: () => Promise<void>): void;
    /** This Machine's environment for staging a release for the target (managed tools root, GitHub token); GitHub is the boundary. */
    agentCliInstall?: Readonly<{ env?: NodeJS.ProcessEnv; deps?: Parameters<typeof installAgentCliForTarget>[0]['deps'] }>;
    signal?: AbortSignal;
}>): Promise<SessionTargetLaunch & Required<Pick<SessionTargetLaunch, 'workspace'>> & Readonly<{ retainedCopy?: SessionRetainedCopyFactV1 }>> {
    const signal = input.signal ?? new AbortController().signal;
    if (input.requestAuthMaterializedRoot) {
        throw refusal('connected_service_target_unsupported', 'This Agent credential is served on this Machine only and cannot reach a Session target');
    }
    const { credentialEntries, runtime, sessionTarget } = await readSessionTargetAgent(input.agent);
    if (input.materializedRoot && !credentialEntries?.length) {
        throw refusal('connected_service_target_unsupported', 'This Agent does not declare which credential files a Session target needs');
    }
    if (!/^[A-Za-z0-9._-]+$/u.test(input.sessionKey)) throw refusal('invalid_request', 'Session target key is not a plain name');
    const command = input.agentCommand;
    const program = input.agentProgram ?? command;
    const executable = program ? await readExecutablePlatform(program).catch(() => null) : null;
    if (command && !await canAgentCliRunInSessionTarget({ sessionTarget, runtimeSpec: runtime, platform: input.target.platform.os,
        isNativeProgram: async () => executable !== null && executable !== 'script' })) {
        throw agentCliUnavailableInTarget(input.target.platform);
    }
    const q = safeBashSingleQuote;
    const sessions = posix.join(input.target.home, '.happier', 'sessions');
    const base = posix.join(sessions, input.sessionKey);
    const run = async (command: string, operationSignal = signal) => {
        operationSignal.throwIfAborted();
        const result = await input.target.exec(command, operationSignal);
        if (result.status !== 0) throw refusal('provider_unavailable', 'A Session target launch command failed in the guest');
        return result.stdout;
    };
    const correlation = { sessionId: input.sessionId };
    const targetLifetime = input.target.lifetime ?? signal;
    const executables: Record<string, string> = {};
    const prepareRelease = async (operationSignal: AbortSignal) => {
        if (!command) return;
        operationSignal.throwIfAborted();
        const { platform } = input.target;
        const release = executable && executable !== 'script' && executable.os === platform.os && executable.arch === platform.arch
            ? await readOwnAgentCliRelease(command, runtime, platform.os)
            : await measureSessionLaunchPhase('guest_agent_cli_stage', correlation, () =>
                stageAgentCliReleaseForTarget({ platform, runtime, install: input.agentCliInstall, signal: operationSignal }));
        if (!release) {
            // This Machine's program doesn't fit the target: refuse now, not after the Project files were copied.
            planAgentCliInstallInTarget({ platform, runtime });
            return;
        }
        return await measureSessionLaunchPhase('guest_agent_cli_transfer', correlation, () =>
            placeAgentCliRelease({ target: input.target, sessionKey: input.sessionKey, release,
                run: command => run(command, operationSignal), signal: operationSignal, targetSignal: targetLifetime }));
    };

    const agentHome = posix.join(base, 'agent-home');
    const materializedRoot = input.materializedRoot;
    const credentialFiles = materializedRoot ? await listDeclaredCredentialFiles(materializedRoot, credentialEntries ?? []) : [];
    const archiveRoot = credentialFiles.length > 0 ? materializedRoot : null;
    const bindSessionDirectoryCleanup = () => {
        signal.throwIfAborted();
        activeSessionTargetKeys.add(input.sessionKey);
        // Keep a crashed runner's credentials while its Agent still holds the Session's lock.
        input.onSessionEnd(async () => {
            try { await input.target.exec(`if ${q(input.target.helperPath)} file-lock -n -x ${q(`${base}/.live`)} -- true 2>/dev/null; then rm -rf ${q(base)}; fi`, targetLifetime); }
            finally { activeSessionTargetKeys.delete(input.sessionKey); }
        });
    };
    const prepareEmptyAgentHome = async () => {
        bindSessionDirectoryCleanup();
        await measureSessionLaunchPhase('guest_session_directory', correlation, () =>
            run(`umask 077; mkdir -p ${q(agentHome)}`));
    };

    let workspace: NonNullable<SessionTargetLaunch['workspace']>;
    let retainedCopy: SessionRetainedCopyFactV1 | undefined;
    let executablePath: string | undefined;
    const parallelPreparation = Boolean(command && (input.projectFiles || !archiveRoot));
    const overlapAgentHome = parallelPreparation && !archiveRoot;
    if (parallelPreparation) {
        const stop = new AbortController();
        const preparationSignal = AbortSignal.any([signal, stop.signal]);
        const workspacePreparation = prepareSessionTargetWorkspace(input, preparationSignal);
        const work = [
            // With an existing workspace, settle its validation before issuing guest effects.
            input.projectFiles ? workspacePreparation : await workspacePreparation,
            prepareRelease(preparationSignal),
            ...(overlapAgentHome ? [prepareEmptyAgentHome()] : []),
        ] as const;
        try {
            [{ workspace, retainedCopy }, executablePath] = await Promise.all(work);
        } catch (error) {
            // Cancel the transfers and wait for the already-issued mkdir before Session cleanup.
            stop.abort(error);
            const [, , home] = await Promise.allSettled(work);
            // Existing-workspace launches historically settled the private home before the release.
            if (!input.projectFiles && home?.status === 'rejected') throw home.reason;
            throw error;
        }
    } else {
        ({ workspace, retainedCopy } = await prepareSessionTargetWorkspace(input, signal));
    }
    signal.throwIfAborted();

    const env: Record<string, string> = {};
    if (materializedRoot) {
        const root = materializedRoot;
        for (const [name, value] of Object.entries(input.runnerEnvironment)) {
            const rest = isAbsolute(value) ? isWithin(root, value) : null;
            if (rest !== null) env[name] = rest ? posix.join(agentHome, ...rest.split(sep)) : agentHome;
        }
    }

    if (archiveRoot) {
        bindSessionDirectoryCleanup();
        const root = archiveRoot;
        await measureSessionLaunchPhase('guest_credential_transfer', correlation, async () => {
            const unpack = [
                `set -eu; umask 077; mkdir -p ${q(agentHome)}`,
                `tar -xf - -C ${q(agentHome)}`,
                `printf 'delivered\\n'`,
            ].join('\n');
            const channel = input.target.openChannel(['sh', '-c', unpack], signal);
            try {
                const archive = Readable.from(createTar(
                    { cwd: root, follow: false, portable: true, strict: true },
                    credentialFiles,
                ));
                const [reply] = await Promise.all([readStreamText(channel), pipeline(archive, channel, { signal })]);
                if (reply !== 'delivered\n') {
                    throw refusal('provider_unavailable', 'A Session target launch command failed in the guest');
                }
            } catch (error) {
                signal.throwIfAborted();
                if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') throw error;
                throw refusal('provider_unavailable', 'A Session target launch command failed in the guest');
            } finally {
                channel.destroy();
            }
        });
    } else if (!overlapAgentHome) {
        await prepareEmptyAgentHome();
    }

    // Materialized home selectors already have guest paths, not the runner's host paths.
    const providerEnvironmentKeys = input.providerEnvironmentKeys?.filter(key => !Object.hasOwn(env, key));
    Object.assign(env, input.target.agentEnvironment);
    // Provider selection replaces target defaults, including explicit unsets.
    // Names alone enter placement metadata; each launch supplies its admitted values.
    for (const key of providerEnvironmentKeys ?? []) delete env[key];
    const installEnvironment: NodeJS.ProcessEnv = { ...env };
    for (const key of providerEnvironmentKeys ?? []) installEnvironment[key] = input.runnerEnvironment[key];

    if (command && !parallelPreparation) {
        executablePath = await prepareRelease(signal);
    }
    if (command && executablePath) executables[command] = executablePath;
    else if (command) {
        executables[command] = await measureSessionLaunchPhase('guest_agent_cli_install', correlation, () =>
            installAgentCliInTarget({ target: input.target, runtime, env: installEnvironment,
                environmentPath: posix.join(base, 'install.environment'), signal }));
    }
    // Sweep ended Session directories off the launch critical path once launch prep has completed.
    if (!targetLifetime.aborted) {
        void input.target.exec(sweepEndedSessionsCommand(sessions, input.target.helperPath), targetLifetime).catch(() => undefined);
    }
    return { executables, env, ...(providerEnvironmentKeys?.length ? { providerEnvironmentKeys } : {}), ...(retainedCopy ? { retainedCopy } : {}),
        workspace, runtimeHome: base, lockPath: posix.join(base, '.live'), lockExecutable: input.target.helperPath };
}

/**
 * The home folder is where a start lands without a choice, so only a source that names it brings its files.
 * A Session whose files were already copied keeps working in that copy.
 */
async function startsInHomeFolderOnly(files: NonNullable<Parameters<typeof deliverSessionTargetLaunch>[0]['projectFiles']>,
    hostRoot: string): Promise<boolean> {
    if (files.retainedCopyRoot || files.projectFilesSource || files.projectFilesSourceWorkspace || files.selection?.kind === 'git_clone') return false;
    return await realpath(hostRoot) === await realpath(homedir());
}

export async function prepareSessionTargetWorkspace(
    input: Pick<Parameters<typeof deliverSessionTargetLaunch>[0], 'target' | 'workspace' | 'projectFiles' | 'sessionKey'>,
    signal: AbortSignal,
): Promise<Readonly<{ workspace: NonNullable<SessionTargetLaunch['workspace']>; directory: string; retainedCopy?: SessionRetainedCopyFactV1 }>> {
    signal.throwIfAborted();
    let workspace = input.workspace;
    let copiedDirectory: string | undefined;
    let retainedCopy: SessionRetainedCopyFactV1 | undefined;
    if (input.projectFiles && input.projectFiles.selection?.kind !== 'none'
        && !await startsInHomeFolderOnly(input.projectFiles, workspace.hostRoot)) {
        if (input.projectFiles.selection?.kind === 'sync' && !input.projectFiles.prepareSync) {
            throw refusal('project_files_mode_unavailable', 'This Project files mode is unavailable for the target');
        }
        // Each requester has a private Sync link. Its guest folder also needs requester scope,
        // like a finite copy, when two Accounts may start from the same source.
        const { requesterAccountId } = input.projectFiles;
        const targetPathForRoot = (root: string) => posix.join(input.target.home, '.happier', 'workspaces', createHash('sha256').update(root).digest('hex'));
        const targetPathForCopy = (root: string) => targetPathForRoot(JSON.stringify([requesterAccountId, root]));
        const retainedGitPath = input.projectFiles.selection?.kind === 'git_clone' ? input.projectFiles.retainedGitCheckoutPath : undefined;
        if (retainedGitPath && await (await import('@/workspaces/sync/materializeManagedWorkspaceSyncSeed'))
            .inspectManagedWorkspaceSyncSeedTarget({ target: input.target, targetPath: retainedGitPath, signal }) === 'reused') {
            workspace = { hostRoot: input.workspace.hostRoot, targetRoot: retainedGitPath };
        } else if (input.projectFiles.selection?.kind === 'git_clone') {
            const selection = input.projectFiles.selection;
            const { source } = selection;
            const identity = normalizeScmHostingRepositoryIdentity({ kind: source.provider.kind,
                deployment: source.provider.baseUrl, repository: source.repository.nameWithOwner });
            // A target without a requester-owned repository scope gets a fresh Session clone.
            // A recorded checkout that is gone or emptied is made again in its own place, where the next reopening looks.
            if (retainedGitPath) await input.target.exec(`rmdir ${safeBashSingleQuote(retainedGitPath)} 2>/dev/null || :`, signal);
            const targetPath = retainedGitPath ?? targetPathForRoot(JSON.stringify({ repository: identity, branch: input.projectFiles.selection.branch,
                sessionKey: input.sessionKey }));
            const { materializeManagedProjectClone } = await import('@/scm/rpc/repositoryProvisioningDispatch');
            const { requesterScmAccounts, acquireGitHubAppCloneToken, resolveScmRegistry } = input.projectFiles;
            const registry = await resolveScmRegistry?.(signal);
            const clone = () => materializeManagedProjectClone({ target: input.target,
                selection, destinationParentPath: posix.dirname(targetPath), destinationDirectoryName: posix.basename(targetPath),
                acquireGitHubAppCloneToken, registry, signal });
            const materialized = requesterScmAccounts === undefined ? await clone()
                : await runWithAdmittedScmRequesterCredentials(requesterScmAccounts, clone);
            workspace = { hostRoot: input.workspace.hostRoot, targetRoot: materialized.targetRoot };
            input.projectFiles.onManagedGitCheckout?.(materialized.targetRoot);
            if (materialized.baseline) input.projectFiles.onWorkspaceSeed?.(materialized.baseline);
        } else if (input.projectFiles.projectFilesSourceWorkspace) {
            const sourceWorkspace = input.projectFiles.projectFilesSourceWorkspace;
            const targetRootPath = resolveRetainedCopyPath({ home: input.target.home, requesterAccountId,
                sourceWorkspace });
            // A reopened Session goes on in its copy, and a new one in the work a kept target already holds for this folder.
            // A sync relationship outlives the Session by itself.
            const keptRoot = input.projectFiles.retainedCopyRoot ?? (input.projectFiles.selection?.kind === 'sync' ? undefined : targetRootPath);
            if (keptRoot && await (await import('@/workspaces/sync/materializeManagedWorkspaceSyncSeed'))
                .inspectManagedWorkspaceSyncSeedTarget({ target: input.target, targetPath: keptRoot, signal }) === 'reused') {
                workspace = { hostRoot: sourceWorkspace.rootPath, targetRoot: keptRoot };
                assertSessionTargetWorkspaceUnambiguous(workspace);
                retainedCopy = input.projectFiles.selection?.kind === 'sync' ? undefined
                    : await readRetainedCopy(input, keptRoot, signal);
                return { workspace, directory: workspace.targetRoot, ...(retainedCopy ? { retainedCopy } : {}) };
            }
            workspace = { hostRoot: sourceWorkspace.rootPath, targetRoot: targetRootPath };
            // The SOURCE owner carries admitted original-Machine bytes; the
            // controller must never interpret that root as its own local path.
            // Sync's existing relationship bootstrap also seeds its source,
            // while finite Copy once uses the same SOURCE transport directly.
            if (input.projectFiles.selection?.kind !== 'sync') {
                if (!input.projectFiles.prepareSource) throw refusal('workspace_source_operation_unavailable', 'The selected Project files source transport is unavailable');
                const materialized = await input.projectFiles.prepareSource({ sourceWorkspace, targetRootPath, signal,
                    ...(input.projectFiles.selection && 'contentPolicy' in input.projectFiles.selection
                        && input.projectFiles.selection.contentPolicy ? { contentPolicy: input.projectFiles.selection.contentPolicy } : {}) });
                workspace = { hostRoot: sourceWorkspace.rootPath, targetRoot: materialized.targetRootPath };
                input.projectFiles.onWorkspaceSeed?.(materialized.baseline, materialized.targetWorkspace, materialized.contentPolicyDigest);
            }
        } else {
            if (input.projectFiles.projectFilesSource) throw refusal('workspace_source_operation_unavailable', 'The selected Project files source is unavailable');
            const sourcePath = await realpath(input.workspace.hostRoot);
            const { materializeManagedWorkspaceSyncSeed } = await import('@/workspaces/sync/materializeManagedWorkspaceSyncSeed');
            const materialized = await materializeManagedWorkspaceSyncSeed({ target: input.target,
                sourcePath, targetPath: targetPathForCopy, retainedTargetPath: input.projectFiles.retainedCopyRoot,
                activeServerDir: input.projectFiles.activeServerDir,
                registry: await input.projectFiles.resolveScmRegistry?.(signal), signal, onProgress: input.projectFiles.onProgress,
                ...(input.projectFiles.selection && 'contentPolicy' in input.projectFiles.selection
                    && input.projectFiles.selection.contentPolicy ? { contentPolicy: input.projectFiles.selection.contentPolicy } : {}) });
            workspace = materialized.workspace;
            if (input.projectFiles.selection?.kind !== 'sync') copiedDirectory = materialized.targetRoot;
            if (materialized.outcome === 'copied') input.projectFiles.onWorkspaceSeed?.(materialized.baseline ?? null);
            else if (input.projectFiles.selection?.kind !== 'sync') retainedCopy = await readRetainedCopy(input, workspace.targetRoot, signal);
        }
        if (input.projectFiles.selection?.kind === 'sync') {
            const materialized = await input.projectFiles.prepareSync!({ sourceRootPath: workspace.hostRoot, targetRootPath: workspace.targetRoot,
                mode: input.projectFiles.selection.mode, signal,
                ...(input.projectFiles.selection.contentPolicy ? { contentPolicy: input.projectFiles.selection.contentPolicy } : {}) });
            if (materialized.targetWorkspace) {
                workspace = { hostRoot: workspace.hostRoot, targetRoot: materialized.targetWorkspace.rootPath };
                input.projectFiles.onWorkspaceSeed?.(undefined, materialized.targetWorkspace, materialized.contentPolicyDigest);
            }
        }
    }
    assertSessionTargetWorkspaceUnambiguous(workspace);
    return { workspace, directory: copiedDirectory ?? workspace.targetRoot, ...(retainedCopy ? { retainedCopy } : {}) };
}

async function readRetainedCopy(
    input: Pick<Parameters<typeof deliverSessionTargetLaunch>[0], 'target' | 'projectFiles'>,
    folder: string,
    signal: AbortSignal,
): Promise<SessionRetainedCopyFactV1> {
    const registry = await input.projectFiles?.resolveScmRegistry?.(signal);
    const gitMarker = await input.target.exec(`if [ -e ${safeBashSingleQuote(posix.join(folder, '.git'))} ]; then printf git; fi`, signal);
    const factInput = { folder, registry, signal,
        origin: folder === input.projectFiles?.retainedCopyRoot ? input.projectFiles.retainedCopyOrigin ?? null : null };
    if (gitMarker.status !== 0 || gitMarker.stdout !== 'git') return await readRetainedCopyFact(factInput);
    return await runWithHolderWorkspaceSource({ target: input.target, rootPath: folder, signal }, () => readRetainedCopyFact({
        ...factInput, source: currentWorkspaceSource() }));
}

async function readRetainedCopyFact(input: Readonly<{
    source?: WorkspaceSource;
    folder: string;
    registry?: ScmBackendRegistry;
    signal: AbortSignal;
    origin?: WorkspaceAddressV2 | null;
    seededAtMs?: number | null;
}>): Promise<SessionRetainedCopyFactV1> {
    const observedAtMs = Date.now();
    let revision: SessionRetainedCopyFactV1['revision'] = null;
    let localChangeCount: SessionRetainedCopyFactV1['localChangeCount'] = null;
    try {
        const gitMarker = input.source && await input.source.stat(posix.join(input.folder, '.git'));
        if (gitMarker && (gitMarker.isFile() || gitMarker.isDirectory())) {
            const status = await runWithWorkspaceSource(input.source, () => {
                const request = { cwd: input.folder, detail: 'summary' as const };
                return runScmRoute<typeof request, Awaited<ReturnType<ScmBackend['statusSnapshot']>>>({
                    request, workingDirectory: input.folder, registry: input.registry, signal: input.signal,
                    onNonRepository: () => notRepositoryResponse(),
                    runWithBackend: ({ context, selection }) => selection.backend.kind === 'git'
                        ? selection.backend.statusSnapshot({ context, request }) : Promise.resolve(notRepositoryResponse()),
                });
            });
            if (status.success && status.snapshot) {
                revision = status.snapshot.branch.headOid ?? null;
                localChangeCount = summarizeScmChanges(status.snapshot.entries, status.snapshot.totals).changedFiles;
            }
        }
    } catch {
        input.signal.throwIfAborted();
        logger.debug('[managed] Retained copy Git details unavailable');
    }
    return { folder: input.folder, revision, localChangeCount, observedAtMs, seededAtMs: input.seededAtMs ?? null,
        origin: input.origin ?? null, comparison: 'unknown' };
}

export async function readRetainedCopyPreviewFromLocal(input: Readonly<{
    home: string;
    requesterAccountId: string;
    sourceWorkspace: WorkspaceAddressV2;
    registry?: ScmBackendRegistry;
    signal: AbortSignal;
}>): Promise<Exclude<SessionRetainedCopyLookupResultV1, { kind: 'not_known' }>> {
    const folder = resolveRetainedCopyPath(input);
    let entry: Awaited<ReturnType<typeof localWorkspaceSource.stat>>;
    try { entry = await localWorkspaceSource.stat(folder); }
    catch { return { kind: 'none' }; }
    if (!entry.isDirectory()) return { kind: 'none' };
    return { kind: 'copy', retainedCopy: await readRetainedCopyFact({ source: localWorkspaceSource, folder,
        registry: input.registry, signal: input.signal }) };
}

type AgentCliRelease = Readonly<{ root: string; files: ReadonlyArray<string>; command: string }>;

/** This Machine's own Agent CLI, with the helper programs its release declares when they lie beside it. */
async function readOwnAgentCliRelease(
    command: string,
    runtime: AgentCliRuntimeDescriptor | null,
    os: ManagedSessionTarget['platform']['os'],
): Promise<AgentCliRelease> {
    const install = runtime?.managedInstall;
    const declared = install?.kind === 'github_release_binary' ? (install.archiveEntriesByPlatform?.[os] ?? []).map(entry => entry.destinationPath) : [];
    // Installers put only a link on PATH; the helpers lie beside the program itself.
    const program = await realpath(command);
    const own = declared.find(file => program.split(sep).join('/').endsWith(`/${file}`));
    if (!own) return { root: dirname(command), files: [basename(command)], command: basename(command) };
    const root = program.slice(0, -own.length - 1);
    const installed = await Promise.all(declared.map(async file =>
        (await stat(join(root, ...file.split('/'))).catch(() => null))?.isFile() ? file : null));
    return { root, files: installed.filter(file => file !== null).sort(), command: own };
}

/**
 * The Agent's GitHub release for a target of another OS or architecture, staged
 * on this Machine by the install owner. `null` when the Agent has no such
 * release (its CLI installs through a vendor recipe in the target instead).
 */
async function stageAgentCliReleaseForTarget(input: Readonly<{
    platform: ManagedSessionTarget['platform'];
    runtime: AgentCliRuntimeDescriptor | null;
    install: Parameters<typeof deliverSessionTargetLaunch>[0]['agentCliInstall'];
    signal: AbortSignal;
}>): Promise<AgentCliRelease | null> {
    const { platform } = input;
    if (!input.runtime) return null;
    const staged = await installAgentCliForTarget({ runtimeSpec: input.runtime, target: { platform: platform.os, arch: platform.arch },
        env: input.install?.env ?? process.env, ...(input.install?.deps ? { deps: input.install.deps } : {}), signal: input.signal });
    if (!staged.ok && staged.errorCode === 'no-recipe') return null;
    const unavailable = (detail: string) => refusal('agent_cli_target_unavailable', `This Agent CLI cannot run in a ${platform.os}-${platform.arch} target: ${detail}`);
    if (!staged.ok) throw unavailable(`its ${platform.arch} release could not be staged on this Machine (${staged.errorCode})`);
    // The asset declaration is the catalog's: a release that is not an executable for the target is never placed.
    const executable = await readExecutablePlatform(staged.command).catch(() => null);
    if (!executable || executable === 'script' || executable.os !== platform.os || executable.arch !== platform.arch) {
        throw unavailable(`its release is not a ${platform.os}-${platform.arch} executable`);
    }
    return { root: staged.installDir, files: staged.files, command: relative(staged.installDir, staged.command).split(sep).join('/') };
}

/**
 * Places an Agent CLI's files (the executable, plus the declared files of a
 * managed release) once per content digest in the target
 * (`~/.happier/agent-cli/<sha256 of the sha256sum list>/`): streamed through
 * the provider channel into a staging directory, verified there against the
 * digests computed here, then moved into place. Returns the placed executable.
 */
async function placeAgentCliRelease(input: Readonly<{
    target: Pick<ManagedSessionTarget, 'id' | 'home' | 'exec' | 'openChannel'>;
    sessionKey: string;
    release: AgentCliRelease;
    run(command: string): Promise<string>;
    signal: AbortSignal;
    targetSignal: AbortSignal;
}>): Promise<string> {
    const q = safeBashSingleQuote;
    const { release } = input;
    const hashed = await Promise.all(release.files.map(async file => ({
        file,
        ...(await hashFileWithStat(join(release.root, ...file.split('/')), input.signal)),
    })));
    const list = hashed.map(({ digest, file }) => `${digest}  ${file}\n`).join('');
    const listHash = createHash('sha256').update(list).digest('hex');
    const directory = posix.join(input.target.home, '.happier', 'agent-cli', listHash);
    // BSD sha256sum requires an explicit operand when checking a manifest on stdin.
    const verifies = (dir: string) => `(${REMOTE_SHA256_FILE_FUNCTION}; cd ${q(dir)} 2>/dev/null && printf '%s' ${q(list)} | sha256_files -c - >/dev/null 2>&1)`;
    const placed = posix.join(directory, release.command);
    const ready = verifies(directory);
    const staged = `${directory}.${input.sessionKey}.staged`;
    const paths = release.files.map(file => posix.join(staged, file));
    try {
        // Prepare the private staging tree on a miss in the same guest call as verification.
        const parents = [...new Set(paths.map(path => posix.dirname(path)))].map(q).join(' ');
        const existing = await input.run(`if ${ready}; then echo present; `
            + `else umask 077; rm -rf ${q(staged)} && mkdir -p ${parents}; fi`);
        if (existing.trim() === 'present') return placed;
        for (const [index, file] of release.files.entries()) {
            // Too large for one provider file put: stream it through the channel, then verify in the guest.
            await writeManagedChannelFile({ path: paths[index]!, bytes: createReadStream(join(release.root, ...file.split('/'))),
                signal: input.signal, openChannel: argv => input.target.openChannel(argv, input.signal) });
        }
        // A directory at the digest that does not verify is replaced; a concurrent Session's completed copy is kept.
        const promoted = await input.run(`if ${verifies(staged)}; then chmod 700 ${paths.map(q).join(' ')} && `
            + `if ${verifies(directory)}; then rm -rf ${q(staged)}; else rm -rf ${q(directory)} && mv -f ${q(staged)} ${q(directory)}; fi; `
            + `if ${verifies(directory)}; then echo promoted; fi; else rm -rf ${q(staged)}; echo mismatch; fi`);
        if (promoted.trim() !== 'promoted') throw refusal('agent_cli_target_unavailable', 'The Agent CLI did not verify in the Session target');
    } catch (error) {
        // Only this Session's incomplete staging path is disposable.
        if (!input.targetSignal.aborted) {
            try {
                const cleanup = await input.target.exec(`rm -rf ${q(staged)}`, input.targetSignal);
                if (cleanup.status !== 0) throw new Error('Guest Agent CLI staging cleanup failed');
            } catch {
                logger.warn('[DAEMON RUN] Failed to remove incomplete guest Agent CLI staging');
            }
        }
        throw error;
    }
    return placed;
}

/** The leased runtime registry members the launch step reads (catalog facts live under `contributes`). */
export type SessionTargetAgentCatalog = Pick<ResolvedExecutablePluginRuntimeRegistry, 'contributes' | 'acquireAgentCatalogEntry'>;

async function readSessionTargetAgent(agent: Readonly<{ id: string; catalog: SessionTargetAgentCatalog }> | null) {
    if (!agent) return { credentialEntries: null, runtime: null, sessionTarget: undefined };
    const entry = agent.catalog.acquireAgentCatalogEntry
        ? await agent.catalog.acquireAgentCatalogEntry(agent.id)
        : agent.catalog.contributes.catalogEntriesById[agent.id];
    const sharing = await entry?.getConnectedServiceStateSharingDescriptor?.();
    const definition = agent.catalog.contributes.agentDefinitionsById.get(agent.id);
    return { credentialEntries: sharing?.authIsolation?.secretEntries ?? null, runtime: definition?.runtimeSpec ?? null,
        sessionTarget: readAgentSessionCapabilities(definition?.richDefinition?.definition)?.sessionTarget };
}


function agentCliUnavailableInTarget({ os, arch }: ManagedSessionTarget['platform']): Error {
    return refusal('agent_cli_target_unavailable', `This Agent CLI cannot run in a ${os}-${arch} target: `
        + 'this Machine\'s CLI cannot run in it and the Agent has no install recipe a target user can run');
}

/** The commands a target user can run to install this Agent there, or the refusal when it has none. */
function planAgentCliInstallInTarget({ platform, runtime }: Readonly<{
    platform: ManagedSessionTarget['platform'];
    runtime: AgentCliRuntimeDescriptor | null;
}>) {
    const planned = runtime ? planAgentCliInstallForRuntime({ runtimeSpec: runtime, platform: platform.os }) : null;
    if (!runtime || !planned?.ok || planned.plan.installMode !== 'vendor_recipe' || planned.plan.requiresAdmin) {
        throw agentCliUnavailableInTarget(platform);
    }
    return { runtime, commands: planned.plan.commands };
}

/**
 * The provider's install recipe run in the target (the guest user's own
 * install, like an Agent install on a member Machine): reused when the CLI is
 * already in one of the provider's declared user bin directories. Only
 * no-admin vendor recipes run there; a managed package needs this Machine's
 * runtime and is not placeable.
 */
async function installAgentCliInTarget(input: Readonly<{
    target: Pick<ManagedSessionTarget, 'home' | 'platform' | 'exec' | 'openChannel'>;
    runtime: AgentCliRuntimeDescriptor | null;
    env: Readonly<NodeJS.ProcessEnv>;
    environmentPath: string;
    signal: AbortSignal;
}>): Promise<string> {
    const { platform } = input.target;
    const unavailable = (detail: string) => refusal('agent_cli_target_unavailable', `This Agent CLI cannot run in a ${platform.os}-${platform.arch} target: ${detail}`);
    const { runtime, commands } = planAgentCliInstallInTarget({ platform, runtime: input.runtime });
    const q = safeBashSingleQuote;
    const binDirectories = (runtime.knownUserBinDirSuffixes ?? []).map(suffix => posix.join(input.target.home, suffix));
    const prelude = [`export HOME=${q(input.target.home)}`,
        ...(binDirectories.length ? [`export PATH=${q(binDirectories.join(':'))}:"$PATH"`] : []), 'cd "$HOME"'].join('; ');
    const run = (command: string) => execWithManagedChannelEnvironment({ path: input.environmentPath,
        environment: input.env, command: `${prelude}; ${command}`, signal: input.signal,
        exec: command => input.target.exec(command, input.signal),
        openChannel: argv => input.target.openChannel(argv, input.signal) });
    const locate = async () => (await run(`command -v ${q(runtime.binaryName)} || true`)).stdout.trim();
    const present = await locate();
    if (present.startsWith('/')) return present;
    for (const step of commands) {
        const runnable = (await run(`command -v ${q(step.cmd)} >/dev/null 2>&1 && echo yes`)).stdout.trim();
        if (runnable !== 'yes') throw unavailable(`its install recipe needs \`${step.cmd}\` in the target`);
        const result = await run([step.cmd, ...step.args].map(q).join(' '));
        if (result.status !== 0) {
            throw unavailable(result.status === 127 ? 'its install recipe needs a command the target does not have' : 'its install recipe failed in the target');
        }
    }
    const installed = await locate();
    if (!installed.startsWith('/')) throw unavailable('its install recipe did not install the CLI where the Agent declares it');
    return installed;
}
