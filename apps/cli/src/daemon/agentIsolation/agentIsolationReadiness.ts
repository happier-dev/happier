import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { constants } from 'node:fs';
import { lstat, mkdtemp, open, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { execFileWithDeadline } from '@happier-dev/cli-common/process';
import { readTailscaleLocalApiContainment } from '@happier-dev/cli-common/tailscale';
import type { MachineAgentIsolationOwnStatusV1, MachineAgentIsolationStatusV1,
  MachineAgentIsolationProbeFailureV1 } from '@happier-dev/protocol/machines/agentIsolationV1';
import { resolveMachineAgentExecutionPlacementV1 } from '@happier-dev/protocol/machines/agentIsolationV1';
import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';
import type { AgentIsolationEffectDependencies } from './agentIsolationProvisioner';
import { readSharedAgentWorkspaceRoots } from './effectIntent';
import { isHostAgentIsolationPolicyUnread, isUnqualifiedSharedAgentIsolationStatus, type HostAgentIsolationLaunchContext, type HostAgentIsolationLaunchSnapshot } from './agentIsolationLaunchPolicy';
import type { SessionMcpLocalTransport } from '@/mcp/runtime/sessionMcpLocalTransport';
import { readProcessCensus } from '@/processes/census/processCensus';
import { terminateProcessTree } from '@/processes/terminate/terminateProcessTree';
import { logger } from '@/ui/logger';
import { createUnixAgentIdentityLaunch } from './unixAgentIdentityAdapter';
import { isAgentIsolationMemberCliCurrent, resolveAgentIsolationSharedLaunchCli, type AgentIsolationMemberCliRuntime } from './memberCliRuntime';
import { readAgentIsolationNativeIdentity, type AgentIsolationMemberNativeIdentity } from './agentIsolationNativeIdentity';
import { buildCgroupProcessLaunchSpec, prepareCgroupProcessLaunchScope } from '@/daemon/platform/linux/linuxProcessLaunchScope';

/** A launch may qualify unknown readiness or repeat a failed native check. It never sets anyone up. */
export function createAgentIsolationNativeReadinessQualification(input: Readonly<{
  read: HostAgentIsolationLaunchContext['read'];
  effects: AgentIsolationEffectDependencies;
}>): NonNullable<HostAgentIsolationLaunchContext['qualifyNativeReadiness']> {
  return async ({ requesterIdentity, signal }) => {
    signal?.throwIfAborted();
    const snapshot = input.read();
    const effects = input.effects;
    if (!requesterIdentity || requesterIdentity.kind === 'unknown' || !snapshot
      || resolveMachineAgentExecutionPlacementV1({ policy: snapshot, platform: effects.platform }) === 'daemon') return;
    const retryable = canRetryNativeReadiness(snapshot.status);
    const version = retryable ? effects.readStatusVersion?.() : undefined;
    const retry = retryable ? async (status: MachineAgentIsolationStatusV1) => {
      if (isDeepStrictEqual(status, snapshot.status)) return;
      try {
        await effects.publishStatus(status, heldStatus => {
          const current = input.read();
          return !!current && current.enabled === snapshot.enabled && current.memberProvisioning === snapshot.memberProvisioning
            && effects.readStatusVersion?.() === version && isDeepStrictEqual(heldStatus, snapshot.status);
        });
      } catch {
        // Admission reads the owner's unavailable status when publication fails.
        logger.warnLocalFile('[agentIsolation] Failed to publish retried native readiness');
      }
    } : undefined;
    const qualified = await observeUnqualifiedAgentIsolationNativeReadiness({ snapshot, effects, signal, retry });
    // Another start that shared this check may have published it, or an Apply taken over since.
    if (retry || !qualified || !isUnqualifiedSharedAgentIsolationStatus(input.read()?.status)) return;
    await effects.publishStatus(qualified);
  };
}

function canRetryNativeReadiness(status: HostAgentIsolationLaunchSnapshot['status']): boolean {
  return status.kind === 'unavailable' && !status.setup && !status.prerequisite
    && (status.code === 'launch_probe_failed' || status.code === 'mcp_socket_access_unavailable' || status.code === 'workspace_not_ready');
}

/** Whether the check at daemon start can take place yet: it needs the read policy and the folder list. */
export function canObserveAgentIsolationNativeReadiness(
  snapshot: Pick<NonNullable<ReturnType<HostAgentIsolationLaunchContext['read']>>, 'enabled' | 'status'>,
  effects: Pick<AgentIsolationEffectDependencies, 'readRoots'>): boolean {
  if (isHostAgentIsolationPolicyUnread(snapshot)) return false;
  return !snapshot.enabled || !isUnqualifiedSharedAgentIsolationStatus(snapshot.status) || effects.readRoots() !== null;
}

/** Starts that need the answer at the same moment share one native check. */
const runningChecks = new WeakMap<AgentIsolationEffectDependencies, Promise<MachineAgentIsolationStatusV1 | undefined>>();

/** Startup restores only the incumbent native proof. It never changes policy,
 * provisions a member, reapplies setup, or retires a predecessor Session. */
export async function observeUnqualifiedAgentIsolationNativeReadiness(input: Readonly<{
  snapshot: Pick<NonNullable<ReturnType<HostAgentIsolationLaunchContext['read']>>, 'enabled' | 'status'> | undefined;
  effects: AgentIsolationEffectDependencies;
  signal?: AbortSignal;
  retry?: (status: MachineAgentIsolationStatusV1) => Promise<void>;
}>): Promise<MachineAgentIsolationStatusV1 | undefined> {
  const { snapshot, effects, signal, retry } = input;
  if (!snapshot?.enabled || (!retry && !isUnqualifiedSharedAgentIsolationStatus(snapshot.status)) || !effects.nativeReadiness) return;
  const { nativeReadiness } = effects;
  const roots = readSharedAgentWorkspaceRoots(effects);
  if (!roots) return;
  signal?.throwIfAborted();
  let check = runningChecks.get(effects);
  if (!check) {
    check = (async () => {
      const status: MachineAgentIsolationStatusV1 = effects.sharedCliRuntime && !await isAgentIsolationMemberCliCurrent(effects.sharedCliRuntime)
        ? { kind: 'unavailable', code: 'payload_not_accessible' }
        : (await observeAgentIsolationNativeReadiness({ installedCli: resolveAgentIsolationSharedLaunchCli(effects),
          roots: roots.map(root => root.path), privateRoots: nativeReadiness.privateRoots, system: nativeReadiness.system })).status;
      if (retry) {
        // All waiters share publication. Startup or retirement cannot publish this result on a different basis.
        await retry(status);
        return undefined;
      }
      return status;
    })().finally(() => runningChecks.delete(effects));
    runningChecks.set(effects, check);
  }
  // A start that is cancelled leaves the check to the others.
  return await raceWithAbort(check, signal);
}

export type AgentIsolationReadinessSystem = Readonly<{ run: typeof execFileWithDeadline }>;
type Unavailable = Extract<MachineAgentIsolationStatusV1, { kind: 'unavailable' }>;

/** Evidence for both Enable admission and the existing demand-driven Security read. */
export async function readAgentIsolationTailscaleReadiness(input: Readonly<{
  signal?: AbortSignal;
  system?: AgentIsolationReadinessSystem;
}>) {
  if (process.platform !== 'linux') return;
  const run = input.system?.run;
  const code = await readTailscaleLocalApiContainment({ signal: input.signal }, {
    readLocalProcessNames: async () => {
      const census = await readProcessCensus({ freshness: 'fresh', scope: 'all', fields: [] });
      if (census.status !== 'ok' || census.partial?.some(row => row.missing.includes('start'))) return null;
      return census.rows.filter(row => row.state !== 'zombie').map(row => row.name);
    },
    ...(run ? {
      runCommand: async ({ command, args, env, timeoutMs, signal }) => {
        const { stdout, stderr } = await run(command, args, { env, timeout: timeoutMs, signal });
        return { command, args, exitCode: 0, stdout: String(stdout), stderr: String(stderr) };
      },
    } : {}),
  }, true);
  if (code === 'absent' || code === 'protected') return;
  return { kind: 'unavailable', code, prerequisite: {
    reason: 'native_effect_pending', requiredFact: 'tailscale_local_admin_api', remedy: 'machines.agentIsolation.preview',
  } } as const satisfies Unavailable;
}

const probeExits = { uid: 71, umask: 72, managed_payload: 73, groups: 74, mcp_authentication: 75,
  workspace: 76, home: 77, user: 78, required_groups: 79, agent_payload: 80, root_sudo: 81,
  docker_socket: 82, private_path: 83, mcp_anonymous: 85 } as const satisfies Partial<Record<MachineAgentIsolationProbeFailureV1['check'], number>> & { required_groups: number };
function probeFailure(identity: MachineAgentIsolationProbeFailureV1['identity'], error: unknown): MachineAgentIsolationProbeFailureV1 {
  const code = error && typeof error === 'object' ? Reflect.get(error, 'code') : undefined;
  if (typeof code === 'number' && Number.isSafeInteger(code) && code >= 0) {
    // The host refused before the launch ran. Only the cause leaves here, never sudo's text.
    if (code === 1 && /^sudo: a password is required$/mu.test(String(Reflect.get(error as object, 'stderr') ?? ''))) {
      return { check: 'sudo_password', exitCode: code, identity };
    }
    const check = Object.entries(probeExits).find(([, exit]) => exit === code)?.[0] as keyof typeof probeExits | undefined;
    return { check: check === 'required_groups' ? 'groups' : check ?? 'launch', exitCode: code, identity };
  }
  const signal = error && typeof error === 'object' ? Reflect.get(error, 'signal') : undefined;
  return { check: 'launch', identity, transportError: signal ? 'signalled'
    : code === 'ENOENT' || code === 'EACCES' ? 'spawn_failed' : 'execution_failed' };
}
function probeUnavailable(failure: MachineAgentIsolationProbeFailureV1): Unavailable {
  const check = failure.check;
  return { kind: 'unavailable', code: check === 'managed_payload' || check === 'agent_payload' ? 'payload_not_accessible'
    : check === 'mcp_authentication' || check === 'mcp_anonymous' ? 'mcp_socket_access_unavailable'
    : check === 'workspace' ? 'workspace_not_ready'
    : (check === 'groups' && !('exitCode' in failure && failure.exitCode === probeExits.required_groups))
      || check === 'root_sudo' || check === 'docker_socket' || check === 'private_path'
      ? 'local_admin_api_accessible' : 'launch_probe_failed', probeFailure: failure };
}

// This fixed host-authored program runs only through the incumbent framed
// RunAs shim. No Workspace/provider command or custodian environment is read.
const nativeLaunchChecks = `[ "$(id -u)" = "$1" ] && [ "$1" != 0 ] || exit ${probeExits.uid}
[ "$HOME" = "$2" ] || exit ${probeExits.home}
[ "$USER" = "$READINESS_EXPECTED_USER" ] || exit ${probeExits.user}
groups=$(id -G)
case " $groups " in *" \${READINESS_ALLOWED_GROUPS#* } "*) ;; *) exit ${probeExits.required_groups} ;; esac
for group in $groups; do
  case " $READINESS_ALLOWED_GROUPS " in *" $group "*) ;; *) exit ${probeExits.groups} ;; esac
done
case "$(umask)" in 0002|002) ;; *) exit ${probeExits.umask} ;; esac
[ -x "$3" ] && [ ! -w "$3" ] || exit ${probeExits.managed_payload}
`;

const nativeProbe = `set -eu
runtime_home=$6
private_count=$7
trap 'rm -rf -- "$runtime_home"' 0
trap 'exit 1' HUP INT TERM
${nativeLaunchChecks}
set +e
sudo -n -u root -- /usr/bin/true >/dev/null 2>&1
root_status=$?
set -e
[ "$root_status" = 1 ] || exit ${probeExits.root_sudo}
if [ -S /var/run/docker.sock ]; then
  [ ! -w /var/run/docker.sock ] || exit ${probeExits.docker_socket}
  set +e
  curl --disable --silent --show-error --unix-socket /var/run/docker.sock http://localhost/_ping >/dev/null 2>&1
  docker_status=$?
  set -e
  [ "$docker_status" = 7 ] || exit ${probeExits.docker_socket}
fi
[ ! -r "$4" ] && [ ! -w "$4" ] || exit ${probeExits.private_path}
[ "$(curl --disable --silent --show-error --unix-socket "$5" --header "@$READINESS_HEADERS" http://localhost/readiness)" = ready ] || exit ${probeExits.mcp_authentication}
[ "$(curl --disable --silent --show-error --unix-socket "$5" --output /dev/null --write-out '%{http_code}' http://localhost/readiness)" = 401 ] || exit ${probeExits.mcp_anonymous}
shift 7
while [ "$private_count" -gt 0 ]; do
  [ ! -r "$1" ] && [ ! -w "$1" ] || exit ${probeExits.private_path}
  shift
  private_count=$((private_count - 1))
done
workspace_index=0
for root do
  [ -r "$root/daemon" ] && [ -w "$root/daemon" ] &&
    printf agent >> "$root/daemon" && printf agent > "$root/agent" || {
      printf '%s\\n' "$workspace_index"
      exit ${probeExits.workspace}
    }
  workspace_index=$((workspace_index + 1))
done
cat "$READINESS_CHALLENGE"
`;

const memberProbe = `set -eu
runtime_home=$4
trap 'rm -rf -- "$runtime_home"' 0
trap 'exit 1' HUP INT TERM
${nativeLaunchChecks}
[ "$#" -lt 6 ] || { [ -x "$5" ] && { [ "$5" = "$6" ] || [ -r "$6" ]; }; } || exit ${probeExits.agent_payload}
printf 'member-native-ready\\n'
`;

/** Explicit own-status demand only. The caller supplies its single qualified
 * native observation; this never discovers/provisions an identity or publishes
 * global effectiveness. Actual RunAs and payload access are checked as member. */
export async function observeAgentIsolationMemberLaunchReadiness(input: Readonly<{
  installedCli: string;
  memberCliRuntime?: AgentIsolationMemberCliRuntime;
  memberIdentity: AgentIsolationMemberNativeIdentity;
  /** The host selects this exact Agent tuple once, before granting its launch. */
  agentCliLaunch?: Readonly<{ command: string; resolvedPath: string }>;
  signal?: AbortSignal;
  system?: AgentIsolationReadinessSystem;
}>): Promise<Readonly<{ kind: 'member_native_ready';
  status: Extract<MachineAgentIsolationOwnStatusV1, { protection: 'member_separated' }>['status'];
  directories: NonNullable<Extract<MachineAgentIsolationOwnStatusV1, { protection: 'member_separated' }>['directories']> }> | Unavailable> {
  const unavailable = (code: Unavailable['code']): Unavailable => ({ kind: 'unavailable', code });
  if (process.platform !== 'linux') return unavailable('unsupported_platform');
  input.signal?.throwIfAborted();
  if (input.memberCliRuntime && !await isAgentIsolationMemberCliCurrent(input.memberCliRuntime))
    return unavailable('payload_not_accessible');
  const installedCli = input.memberCliRuntime?.executable ?? input.installedCli;
  const identity = input.memberIdentity;
  const selected = { username: identity.username, uid: identity.agentUid, gid: identity.agentGid,
    home: identity.home, cwd: identity.home };
  const runtimeHome = join(identity.home, 'runtime', `readiness-${randomUUID()}`);
  try {
    // The existing framed shim creates the private operation runtime home. Its
    // controlled finite shell and material-finally own cleanup as that member.
    const launch = createUnixAgentIdentityLaunch({ managedHappierBinaryPath: installedCli,
      memberIdentity: identity, executable: '/bin/sh',
      args: ['-c', memberProbe, 'happier-isolation-readiness', String(identity.agentUid), identity.home,
        installedCli, runtimeHome,
        ...(input.agentCliLaunch ? [input.agentCliLaunch.command, input.agentCliLaunch.resolvedPath] : [])], cwd: identity.home, runtimeHome,
      environment: { PATH: '/usr/bin:/bin', LC_ALL: 'C', READINESS_EXPECTED_USER: identity.username,
        READINESS_ALLOWED_GROUPS: String(identity.agentGid) },
      selectedEnvironmentKeys: ['READINESS_EXPECTED_USER', 'READINESS_ALLOWED_GROUPS'], selectedMaterials: [] });
    const launchSpec = { filePath: launch.command, args: [...launch.args], env: launch.env };
    const scope = await prepareCgroupProcessLaunchScope();
    const scopedLaunch = scope ? buildCgroupProcessLaunchSpec({ launchSpec, scope }) : launchSpec;
    const result = await (input.system?.run ?? execFileWithDeadline)(scopedLaunch.filePath, scopedLaunch.args,
      { env: scopedLaunch.env, inputBytes: launch.stdinPreamble, signal: input.signal, terminateOnAbort: terminateProcessTree });
    input.signal?.throwIfAborted();
    return Buffer.from(result.stdout).equals(Buffer.from('member-native-ready\n'))
      ? { kind: 'member_native_ready', status: { kind: 'effective', platform: 'linux' },
        directories: { home: identity.home, workspace: identity.workspaceRoot } } : probeUnavailable({ check: 'output', exitCode: 0, identity: selected });
  } catch (error) {
    input.signal?.throwIfAborted();
    return probeUnavailable(probeFailure(selected, error));
  }
}

/** Probe work must release its resources before the caller can clean up scratch. */
async function settleProbeWork<Value>(work: readonly Promise<Value>[]): Promise<Value[]> {
  try {
    return await Promise.all(work);
  } catch (error) {
    await Promise.allSettled(work);
    throw error;
  }
}

class WorkspaceProbeError extends Error {
  constructor(readonly workspacePath: string, cause: unknown) {
    super('Workspace readiness probe failed', { cause });
  }
}

type NativeReadinessObservation = Readonly<{
  status: MachineAgentIsolationStatusV1;
  /** Only the manager's setup response carries the affected Workspace path. */
  workspacePath?: string;
}>;

/** Finite native qualification, demanded by startup, explicit CHECK or Apply. No Session is invented: this
 * endpoint has no tools or Account authority and retires before publication.
 * Actual Sessions still supply their own live MCP/materialization lease. */
export async function observeAgentIsolationNativeReadiness(input: Readonly<{
  installedCli: string;
  roots: readonly string[];
  privateRoots: readonly string[];
  signal?: AbortSignal;
  system?: AgentIsolationReadinessSystem;
}>): Promise<NativeReadinessObservation> {
  const unavailable = (code: Unavailable['code']): Unavailable => ({ kind: 'unavailable', code });
  if (process.platform !== 'linux') return { status: unavailable('unsupported_platform') };
  if (!process.getuid?.()) return { status: unavailable('provisioning_unavailable') };
  input.signal?.throwIfAborted();
  const run = input.system?.run ?? execFileWithDeadline;
  let identity: { uid: number; home: string; groups: readonly number[] };
  try {
    const [{ agentUid: uid, agentGid: gid, home }, primaryResult, groupResult] = await Promise.all([
      readAgentIsolationNativeIdentity(input.signal, run),
      run('getent', ['--service=files', 'group', 'happier-agent'], { encoding: 'utf8', signal: input.signal }),
      run('getent', ['--service=files', 'group', 'happier-workspace'], { encoding: 'utf8', signal: input.signal }),
    ]);
    const primary = String(primaryResult.stdout).trim().split(':');
    const group = String(groupResult.stdout).trim().split(':');
    const workspaceGid = Number(group[2]);
    if (!Number.isSafeInteger(gid) || gid <= 0
      || primary.length !== 4 || primary[0] !== 'happier-agent' || Number(primary[2]) !== gid
      || group.length !== 4 || group[0] !== 'happier-workspace' || !Number.isSafeInteger(workspaceGid) || workspaceGid <= 0) return { status: unavailable('agent_user_missing') };
    identity = { uid, home, groups: [gid, workspaceGid] };
  } catch { input.signal?.throwIfAborted(); return { status: unavailable('agent_user_missing') }; }
  let transport: SessionMcpLocalTransport | undefined;
  const scratch: { root: string; path: string; directory: FileHandle }[] = [];
  let authenticated = false, anonymousDenied = false;
  const server = createServer((request, response) => {
    if (!transport?.authenticate(request.headers.authorization)) {
      anonymousDenied = true; response.writeHead(401).end(); return;
    }
    authenticated = true; response.end('ready');
  });
  let phase: Unavailable['code'] = 'mcp_socket_access_unavailable';
  let selected: MachineAgentIsolationProbeFailureV1['identity'] | undefined;
  let observed: MachineAgentIsolationStatusV1;
  let workspacePath: string | undefined;
  const qualify = async (): Promise<MachineAgentIsolationStatusV1> => {
    // Only finite native qualification loads the transport/client graph.
    const { prepareSessionMcpLocalTransport } = await import('@/mcp/runtime/sessionMcpLocalTransport');
    transport = await prepareSessionMcpLocalTransport({ agentUid: identity.uid });
    await transport.listen(server);
    const context = transport.localContext;
    if (!context || !('socketPath' in context)) return unavailable(phase);
    const privateFile = join(dirname(context.socketPath), 'daemon-private');
    await writeFile(privateFile, randomBytes(32), { mode: 0o600, flag: 'wx' });
    phase = 'workspace_not_ready';
    const orderedScratch = (await settleProbeWork(input.roots.map(async (root) => {
      try {
        const path = await mkdtemp(join(root, '.happier-isolation-probe-')).catch(error => {
          // A deleted folder has nothing to check. A launch in it is refused until it exists again.
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
          throw error;
        });
        if (path === null) return null;
        const entry = { root, path, directory: await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW) };
        scratch.push(entry);
        await entry.directory.chmod(0o2770);
        const file = await open(`/proc/self/fd/${entry.directory.fd}/daemon`, 'wx', 0o600);
        try {
          await file.writeFile('daemon');
          // The probe needs the intended Workspace group write bit even under daemon umask 0022.
          await file.chmod(0o660);
        } finally { await file.close(); }
        return entry;
      } catch (error) { throw new WorkspaceProbeError(root, error); }
    }))).filter(entry => entry !== null);
    const cwd = orderedScratch[0]?.root ?? '/srv/happier';
    phase = 'launch_probe_failed';
    const runtimeHome = join(identity.home, 'runtime', `readiness-${randomUUID()}`);
    const challenge = randomBytes(64);
    const launch = createUnixAgentIdentityLaunch({ managedHappierBinaryPath: input.installedCli,
      executable: '/bin/sh', args: ['-c', nativeProbe, 'happier-isolation-readiness', String(identity.uid), identity.home,
        input.installedCli, privateFile, context.socketPath, runtimeHome, String(input.privateRoots.length),
        ...input.privateRoots, ...orderedScratch.map(entry => entry.path)], cwd, runtimeHome,
      environment: { PATH: '/usr/bin:/bin', LC_ALL: 'C', READINESS_HEADERS: join(runtimeHome, 'files/headers'),
        READINESS_CHALLENGE: join(runtimeHome, 'files/challenge'), READINESS_ALLOWED_GROUPS: identity.groups.join(' '),
        READINESS_EXPECTED_USER: 'happier-agent' },
      selectedEnvironmentKeys: ['READINESS_HEADERS', 'READINESS_CHALLENGE', 'READINESS_ALLOWED_GROUPS', 'READINESS_EXPECTED_USER'],
      selectedMaterials: [{ relativePath: 'files/headers', contentBase64: Buffer.from(`Authorization: Bearer ${context.bearerToken}\n`).toString('base64') },
        { relativePath: 'files/challenge', contentBase64: challenge.toString('base64') }], sessionMcpContext: context });
    selected = { username: 'happier-agent', uid: identity.uid, gid: identity.groups[0]!, home: identity.home,
      cwd };
    const result = await run(launch.command, launch.args, { encoding: null, env: launch.env, inputBytes: launch.stdinPreamble,
      signal: input.signal, terminateOnAbort: terminateProcessTree }).catch((error: unknown) => {
        if (error && typeof error === 'object' && Reflect.get(error, 'code') === probeExits.workspace) {
          // Resolve the probe's index against the host's ordered candidates. No native path crosses the boundary.
          const output = String(Reflect.get(error, 'stdout') ?? '');
          const index = Number(output);
          if (Number.isSafeInteger(index) && index >= 0 && output === `${index}\n`) workspacePath = orderedScratch[index]?.root;
        }
        throw error;
      });
    if (!Buffer.from(result.stdout).equals(challenge)) return probeUnavailable({ check: 'output', exitCode: 0, identity: selected });
    if (!authenticated || !anonymousDenied) return probeUnavailable({ check: !authenticated ? 'mcp_authentication' : 'mcp_anonymous',
      exitCode: 0, identity: selected });
    const verifiedRoots = await settleProbeWork(orderedScratch.map(async (entry) => {
      // Agent-writable names cannot grant the daemon authority over a symlink
      // or replaced ancestor. Pin our own directory and open only regular files.
      try {
        const files = await settleProbeWork(([['daemon', 'daemonagent'], ['agent', 'agent']] as const).map(async ([name, expected]) => {
          const file = await open(`/proc/self/fd/${entry.directory.fd}/${name}`, constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK);
          try {
            if (!(await file.stat()).isFile() || await file.readFile('utf8') !== expected) return false;
            if (name === 'agent') await file.appendFile('daemon');
            return true;
          } finally { await file.close(); }
        }));
        return files.every(Boolean) ? undefined : entry.root;
      } catch (error) { throw new WorkspaceProbeError(entry.root, error); }
    }));
    workspacePath = verifiedRoots.find(path => path !== undefined);
    if (workspacePath !== undefined) return probeUnavailable({ check: 'workspace', exitCode: 0, identity: selected });
    input.signal?.throwIfAborted();
    return { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' };
  };
  try {
    observed = await qualify();
  } catch (error) {
    input.signal?.throwIfAborted();
    if (error instanceof WorkspaceProbeError) {
      workspacePath = error.workspacePath;
      observed = selected ? probeUnavailable({ check: 'workspace', exitCode: 0, identity: selected })
        : unavailable('workspace_not_ready');
    } else {
      observed = selected ? probeUnavailable(probeFailure(selected, error)) : unavailable(phase);
    }
  } finally {
    server.closeAllConnections();
    const cleanup = await Promise.allSettled([new Promise<void>(resolve => server.close(() => resolve())),
      transport?.retire(), ...scratch.map(async entry => {
      try {
        const [held, current] = await Promise.all([entry.directory.stat(), lstat(entry.path)]);
        if (held.dev !== current.dev || held.ino !== current.ino || !current.isDirectory() || current.isSymbolicLink()) {
          throw new Error('agent_isolation_probe_cleanup_failed');
        }
        await rm(entry.path, { recursive: true, force: true });
      } finally { await entry.directory.close(); }
    })]);
    for (const [index, result] of cleanup.entries()) {
      if (result.status !== 'rejected') continue;
      // Keep cleanup observable without disclosing paths, native output or
      // replacing the original refusal/cancellation with a cleanup exception.
      logger.warn('[AGENT ISOLATION] Native readiness cleanup failed', {
        code: 'agent_isolation_probe_cleanup_failed', phase: index < 2 ? 'transport' : 'workspace',
      });
    }
  }
  input.signal?.throwIfAborted();
  return { status: observed, ...(workspacePath !== undefined ? { workspacePath } : {}) };
}
