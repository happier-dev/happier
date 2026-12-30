import { DEFAULT_HAPPIER_CLOUD_SERVER_URL } from '../../happierCloud.js';
import { FIRST_PARTY_INSTALL_HOME_ENV_KEY } from '../../firstPartyRuntime/installLayoutContract.js';
import { quoteRemotePathWithHomeExpansion, safeBashSingleQuote } from '../../ssh/shellQuote.js';
import { resolveFirstPartyComponentPublicReleaseVariant } from '../../firstPartyRuntime/componentCatalog.js';
import { normalizeRemoteFirstPartyHomeDir, resolveRemoteFirstPartyInstallHomeFromBinaryPath, resolveRemoteInstalledFirstPartyBinaryPath } from './remoteFirstPartyInstallPath.js';
import { normalizePublicReleaseRingId, normalizePublicReleaseRingLabel, type PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';
import type { ManagedMachineEnrollmentIdentityV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';

export const DEDICATED_DAEMON_INSTALL_HOME = '/opt/happier';

function dedicatedDaemonStatePath(channel: string | undefined): string {
  const ring = normalizePublicReleaseRingId(channel) === 'alpha' ? 'alpha' : 'stable';
  return normalizeRemoteFirstPartyHomeDir(undefined, ring).replace('$HOME', '$happier_home');
}

/** The bootstrap principal supplies privilege only; every ordinary CLI call runs as the dedicated user. */
export function buildDedicatedDaemonInvocationCommand(command: string, channel?: string): string {
  const ringEnvironment = normalizePublicReleaseRingId(channel) === 'alpha'
    ? ' HAPPIER_PUBLIC_RELEASE_CHANNEL=alpha HAPPIER_RELEASE_RING=alpha' : '';
  const identity = [
    'set -eu',
    'happier_uid="$(id -u happier)"',
    'test "$happier_uid" -ne 0',
    'happier_home="$(getent passwd happier | cut -d: -f6)"',
    'test -n "$happier_home"',
  ].join('; ');
  // runuser preserves the carrier's working directory, which the daemon user may not be able to traverse.
  const commandFromHome = `cd "$HOME" || exit $?; ${command}`;
  const invocation = `env -i HOME="$happier_home" USER=happier LOGNAME=happier SHELL=/bin/bash PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin HAPPIER_HOME_DIR="${dedicatedDaemonStatePath(channel)}"${ringEnvironment} HAPPIER_FIRST_PARTY_INSTALL_HOME=${DEDICATED_DAEMON_INSTALL_HOME} XDG_RUNTIME_DIR="/run/user/$happier_uid" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$happier_uid/bus" sh -c ${safeBashSingleQuote(commandFromHome)}`;
  const switchUser = buildBootstrapRootCommand(`${identity}; exec runuser -u happier -- ${invocation}`);
  return `if [ "$(id -u)" = "$(id -u happier)" ]; then ${identity}; exec ${invocation}; else ${switchUser}; fi`;
}

/** Fixed bootstrap transport, shared by SSH and native exec. No root daemon fallback. */
export function buildBootstrapRootCommand(command: string): string {
  const invocation = `sh -c ${safeBashSingleQuote(command)}`;
  return `if [ "$(id -u)" -eq 0 ]; then ${invocation}; else sudo -n -- ${invocation}; fi`;
}

/** Minimal Linux guests may lack the shared library needed to launch the bundled CLI. */
export function buildLinuxGuestCliLibrarySetupCommand(): string {
  return 'if ! { PATH="$PATH:/usr/sbin:/sbin" command -v ldconfig >/dev/null 2>&1 && PATH="$PATH:/usr/sbin:/sbin" ldconfig -p 2>/dev/null | grep -Fq "libatomic.so.1"; }; then '
    + 'if command -v apt-get >/dev/null 2>&1; then DEBIAN_FRONTEND=noninteractive apt-get update -qq >/dev/null && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends libatomic1 >/dev/null; '
    + 'elif command -v dnf >/dev/null 2>&1; then dnf install -y -q libatomic >/dev/null; '
    + 'elif command -v yum >/dev/null 2>&1; then yum install -y -q libatomic >/dev/null; '
    + 'elif command -v apk >/dev/null 2>&1; then apk add --no-cache libatomic >/dev/null; '
    + 'fi; fi';
}

/** Account/home creation is the only pre-installer effect; later effects use the installed typed interpreter. */
export function buildDedicatedDaemonAccountCommand(channel?: string): string {
  const stateDir = `"${dedicatedDaemonStatePath(channel)}"`;
  // Check OS before attempting privilege escalation so non-Linux hosts refuse
  // deterministically in the same exec RTT without invoking sudo.
  return `if [ "$(uname -s)" != Linux ]; then printf "%s\\n" dedicated_identity_unsupported; exit 1; fi; ${buildBootstrapRootCommand([
    'set -eu',
    // Preserve the prerequisite cause before attempting any account effects.
    'if ! { test "$(uname -s)" = Linux && command -v systemctl >/dev/null && command -v loginctl >/dev/null && command -v runuser >/dev/null && test -d /run/systemd/system; }; then printf "%s\\n" dedicated_identity_unsupported; exit 1; fi',
    'if ! id happier >/dev/null 2>&1; then useradd --create-home --user-group --shell /bin/bash happier; usermod --lock happier; fi',
    'happier_uid="$(id -u happier)"',
    'test "$happier_uid" -ne 0',
    'test "$(id -gn happier)" = happier',
    'case "$(passwd -S happier | cut -d\' \' -f2)" in L|LK) ;; *) exit 1 ;; esac',
    'happier_home="$(getent passwd happier | cut -d: -f6)"',
    'test -n "$happier_home" && test "$happier_home" != / && test -d "$happier_home" && test ! -L "$happier_home"',
    'test "$(stat -c %u "$happier_home")" = "$happier_uid"',
    `test ! -L ${stateDir}`,
    `if [ -e ${stateDir} ]; then test "$(stat -c %u ${stateDir})" = "$happier_uid"; fi`,
    `test ! -L ${DEDICATED_DAEMON_INSTALL_HOME}`,
    // Image preparation installs the payload as root before enrollment.
    `if [ -e ${DEDICATED_DAEMON_INSTALL_HOME} ]; then
      test -d ${DEDICATED_DAEMON_INSTALL_HOME}
      install_uid="$(stat -c %u ${DEDICATED_DAEMON_INSTALL_HOME})"
      case "$install_uid" in
        0) chown -hR -P --from=0 happier:happier -- ${DEDICATED_DAEMON_INSTALL_HOME} ;;
        "$happier_uid") ;;
        *) exit 1 ;;
      esac
    fi`,
    `install -d -o happier -g happier -m 0700 "$happier_home" ${stateDir}`,
    `install -d -o happier -g happier -m 0755 ${DEDICATED_DAEMON_INSTALL_HOME}`,
    // The dedicated daemon promotes its payload as an unprivileged user.
    buildLinuxGuestCliLibrarySetupCommand(),
  ].join('; '))}`;
}

/** Binary path, literal argv and ring scope are independent of guest transport. */
export function buildRemoteHappierInvocationCommand(params: Readonly<{
  binaryPath: string;
  args: readonly string[];
  channel?: string;
  firstPartyInstallHome?: string;
}>): string {
  const argvCommand = [quoteRemotePathWithHomeExpansion(params.binaryPath), ...params.args.map(safeBashSingleQuote)].join(' ');
  const envAssignments: string[] = [];
  const installHome = params.firstPartyInstallHome?.trim() || resolveRemoteFirstPartyInstallHomeFromBinaryPath(params.binaryPath);
  if (installHome) {
    envAssignments.push(`${FIRST_PARTY_INSTALL_HOME_ENV_KEY}=${quoteRemotePathWithHomeExpansion(installHome)}`);
  }
  const ring = normalizePublicReleaseRingLabel(params.channel);
  if (ring && ring !== 'stable') {
    envAssignments.push(
      `HAPPIER_PUBLIC_RELEASE_CHANNEL=${safeBashSingleQuote(ring)}`,
      `HAPPIER_RELEASE_RING=${safeBashSingleQuote(ring)}`,
    );
  }
  return envAssignments.length > 0 ? `${envAssignments.join(' ')} ${argvCommand}` : argvCommand;
}

/** Resolve a guest's CLI shim in its user or system-wide installation. */
export function buildInstalledHappierInvocationCommand(params: Readonly<{
  args: readonly string[];
  envAssignments?: readonly string[];
  channel?: string;
}>): string {
  const selected = normalizePublicReleaseRingId(params.channel);
  const rings: readonly PublicReleaseRingId[] = selected ? [selected] : ['stable', 'alpha'];
  const candidates = rings.flatMap(ring => {
    const variant = resolveFirstPartyComponentPublicReleaseVariant({ componentId: 'happier-cli', channel: ring });
    return [normalizeRemoteFirstPartyHomeDir(undefined, ring), DEDICATED_DAEMON_INSTALL_HOME]
      .flatMap(home => variant.installShims.map(name => ({ home, path: `${home}/bin/${name}`, ring })));
  });
  const run = ({ home, path, ring }: (typeof candidates)[number]) => [
    'exec env', ...params.envAssignments ?? [],
    ...(ring === 'alpha' ? [`HAPPIER_HOME_DIR=${quoteRemotePathWithHomeExpansion(normalizeRemoteFirstPartyHomeDir(undefined, ring))}`] : []),
    buildRemoteHappierInvocationCommand({ binaryPath: path, args: params.args, channel: ring, firstPartyInstallHome: home }),
  ].join(' ');
  return `if ${candidates.map(candidate => `[ -x ${quoteRemotePathWithHomeExpansion(candidate.path)} ]; then ${run(candidate)}`).join('; elif ')}; `
    + "else printf '%s\\n' 'Happier was not found in this guest.' >&2; exit 127; fi";
}

/** The private interpreter may load CLI startup code while running as root.
 * Give it disposable runtime state even when sudo can resolve the invoker's home. */
export function buildRemoteMachineEffectInvocationCommand(params: Readonly<{
  binaryPath: string; operationId: string; channel?: string;
}>): string {
  const command = buildRemoteHappierInvocationCommand({ binaryPath: params.binaryPath, channel: params.channel,
    args: ['machine', 'effect-internal', `--operation-id=${params.operationId}`] });
  return [
    'set -eu',
    'effect_home="$(mktemp -d /tmp/happier-machine-effect.XXXXXXXX)"',
    'trap \'rm -rf -- "$effect_home" || :\' EXIT',
    `HAPPIER_HOME_DIR="$effect_home" ${command}`,
  ].join('; ');
}

type JsonRecord = Record<string, unknown>;

function buildRemoteRelayHostCliInvocation(params: Readonly<{
  happier: string;
  mode: 'user' | 'system';
}>): string {
  return params.mode === 'system' ? `sudo -n ${params.happier}` : params.happier;
}

export type RemoteBootstrapCommandLabel =
  | 'preflight.platform'
  | 'server.configure'
  | 'auth.status'
  | 'daemon.status'
  | 'daemon.service.list'
  | 'daemon.service.install'
  | 'daemon.service.uninstallAll'
  | 'daemon.service.start'
  | 'daemon.service.stop'
  | 'daemon.service.restart'
  | 'relay.runtime.install'
  | 'relay.host.uninstall';

function deriveWebappUrl(serverUrl: string, explicitWebappUrl?: string): string {
  if (typeof explicitWebappUrl === 'string' && explicitWebappUrl.trim()) {
    return explicitWebappUrl;
  }
  try {
    return new URL(serverUrl).origin;
  } catch {
    return serverUrl;
  }
}

function normalizeServerUrlForBootstrap(url: string): string {
  return String(url ?? '').trim().replace(/\/+$/, '');
}

function shouldUseCloudProfileId(params: Readonly<{ serverUrl: string; localServerUrl?: string }>): boolean {
  const serverUrl = normalizeServerUrlForBootstrap(params.serverUrl);
  if (!serverUrl || serverUrl !== DEFAULT_HAPPIER_CLOUD_SERVER_URL) return false;
  const localServerUrl = typeof params.localServerUrl === 'string' ? normalizeServerUrlForBootstrap(params.localServerUrl) : '';
  return !localServerUrl || localServerUrl === serverUrl;
}

function buildRelayArgs(params: Readonly<{
  serverUrl: string;
  localServerUrl?: string;
  webappUrl?: string;
  includeLocalServerUrl?: boolean;
}>): string {
  const includeLocalServerUrl = params.includeLocalServerUrl !== false;
  const serverUrl = params.serverUrl.trim();
  const localServerUrl = typeof params.localServerUrl === 'string' ? params.localServerUrl.trim() : '';
  const args = [
    `--server-url ${safeBashSingleQuote(serverUrl)}`,
    ...(includeLocalServerUrl && localServerUrl && localServerUrl !== serverUrl
      ? [`--local-server-url ${safeBashSingleQuote(localServerUrl)}`]
      : []),
    `--webapp-url ${safeBashSingleQuote(deriveWebappUrl(serverUrl, params.webappUrl))}`,
  ];
  return args.join(' ');
}

function buildDaemonServiceEnv(params: Readonly<{
  serverUrl: string;
  localServerUrl?: string;
  webappUrl?: string;
}>): string {
  const localServerUrl = typeof params.localServerUrl === 'string' ? params.localServerUrl.trim() : '';
  const serverUrl = params.serverUrl.trim();
  const shouldPreferLocal = Boolean(localServerUrl) && localServerUrl !== serverUrl;
  const daemonServerUrl = shouldPreferLocal ? localServerUrl : serverUrl;
  const env = [
    `HAPPIER_DAEMON_SERVICE_SERVER_URL=${safeBashSingleQuote(daemonServerUrl)}`,
    `HAPPIER_DAEMON_SERVICE_WEBAPP_URL=${safeBashSingleQuote(deriveWebappUrl(serverUrl, params.webappUrl))}`,
    ...(shouldPreferLocal
      ? [`HAPPIER_DAEMON_SERVICE_PUBLIC_SERVER_URL=${safeBashSingleQuote(serverUrl)}`]
      : []),
  ];
  return env.join(' ');
}

export function buildRemoteBootstrapCommand(params: Readonly<{
  label: RemoteBootstrapCommandLabel;
  serverUrl: string;
  localServerUrl?: string;
  channel?: string;
  webappUrl?: string;
  daemonServiceMode?: 'none' | 'user' | 'system';
  enrollmentIdentity?: ManagedMachineEnrollmentIdentityV1;
  remoteHomeDir?: string;
  installedBinaryPath?: string;
  data?: JsonRecord;
}>): string {
  if (params.enrollmentIdentity?.kind === 'dedicatedDaemonUser') {
    return buildDedicatedDaemonInvocationCommand(buildRemoteBootstrapCommand({
      ...params, enrollmentIdentity: undefined, daemonServiceMode: 'user', remoteHomeDir: DEDICATED_DAEMON_INSTALL_HOME,
    }), params.channel);
  }
  const rawBinaryPath = params.installedBinaryPath ?? resolveRemoteInstalledFirstPartyBinaryPath({
    componentId: 'happier-cli',
    channel: params.channel,
    remoteHomeDir: params.remoteHomeDir,
  });
  const happier = quoteRemotePathWithHomeExpansion(rawBinaryPath);
  const installHome = resolveRemoteFirstPartyInstallHomeFromBinaryPath(rawBinaryPath);
  const installHomeEnv = installHome ? `${FIRST_PARTY_INSTALL_HOME_ENV_KEY}=${quoteRemotePathWithHomeExpansion(installHome)}` : '';
  const withInstallHome = (command: string): string => (installHomeEnv ? `${installHomeEnv} ${command}` : command);
  const withSudoInstallHome = (command: string): string => (installHomeEnv ? `env ${installHomeEnv} ${command}` : command);

  const useCloudId = shouldUseCloudProfileId(params);
  const relayArgs = buildRelayArgs(params);
  const waitTimeoutMs = params.data?.waitTimeoutMs;
  const serviceWaitArgs = typeof waitTimeoutMs === 'number' && Number.isSafeInteger(waitTimeoutMs) && waitTimeoutMs > 0
    ? ` --wait-timeout-ms ${waitTimeoutMs}` : '';
  if (params.label === 'preflight.platform') {
    return "printf '{\"platform\":\"%s\"}\\n' \"$(uname -s | tr '[:upper:]' '[:lower:]')\"";
  }
  if (params.label === 'server.configure') {
    if (useCloudId) {
      return withInstallHome(`${happier} server use cloud --json`);
    }
    return withInstallHome(`${happier} server set ${relayArgs} --json`);
  }
  if (params.label === 'auth.status') {
    return withInstallHome(`${happier} auth status --json`);
  }
  if (params.label === 'daemon.status') {
    return withInstallHome(`${happier} daemon status --json`);
  }
  if (params.label === 'daemon.service.list') {
    return withInstallHome(`${happier} service list --json`);
  }
  if (params.label === 'daemon.service.install') {
    const daemonServiceEnv = withInstallHome(buildDaemonServiceEnv(params));
    if (params.daemonServiceMode === 'system') {
      return `env ${daemonServiceEnv} sudo -E ${happier} service install --mode=system --system-user "$(id -un)"${serviceWaitArgs} --json`;
    }
    return `${daemonServiceEnv} ${happier} service install --mode=user${serviceWaitArgs} --json`;
  }
  if (params.label === 'daemon.service.uninstallAll') {
    return withInstallHome(`${happier} service uninstall --all --yes --json`);
  }
  if (params.label === 'daemon.service.start') {
    const daemonServiceEnv = withInstallHome(buildDaemonServiceEnv(params));
    if (params.daemonServiceMode === 'system') {
      return `env ${daemonServiceEnv} sudo -E ${happier} service start --mode=system${serviceWaitArgs} --json`;
    }
    return `${daemonServiceEnv} ${happier} service start --mode=user${serviceWaitArgs} --json`;
  }
  if (params.label === 'daemon.service.stop') {
    if (params.daemonServiceMode === 'system') {
      return withSudoInstallHome(`sudo -E ${happier} service stop --mode=system --json`);
    }
    return withInstallHome(`${happier} service stop --mode=user --json`);
  }
  if (params.label === 'daemon.service.restart') {
    if (params.daemonServiceMode === 'system') {
      return withSudoInstallHome(`sudo -E ${happier} service restart --mode=system${serviceWaitArgs} --json`);
    }
    return withInstallHome(`${happier} service restart --mode=user${serviceWaitArgs} --json`);
  }
  if (params.label === 'relay.host.uninstall') {
    const relayRuntimeMode = params.data?.relayRuntimeMode === 'system' ? 'system' : 'user';
    const cliInvocation = buildRemoteRelayHostCliInvocation({ happier, mode: relayRuntimeMode });
    return [
      `${cliInvocation} relay host uninstall`,
      `--channel ${safeBashSingleQuote(params.channel ?? 'stable')}`,
      `--mode ${relayRuntimeMode}`,
      '--yes',
      '--json',
    ].join(' ');
  }
  if (params.label === 'relay.runtime.install') {
    const data = params.data ?? {};
    const relayRuntimeMode = data.relayRuntimeMode === 'system' ? 'system' : 'user';
    const cliInvocation = buildRemoteRelayHostCliInvocation({ happier, mode: relayRuntimeMode });
    const relayRuntimeEnv = data.relayRuntimeEnv && typeof data.relayRuntimeEnv === 'object' && !Array.isArray(data.relayRuntimeEnv)
      ? data.relayRuntimeEnv as Record<string, unknown>
      : {};
    const relayRuntimeServerBinaryPath = typeof data.relayRuntimeServerBinaryPath === 'string'
      ? data.relayRuntimeServerBinaryPath.trim()
      : '';
    const envArgs = Object.entries(relayRuntimeEnv).flatMap(([key, value]) => {
      const normalizedKey = key.trim();
      if (!/^[A-Z_][A-Z0-9_]*$/u.test(normalizedKey)) {
        return [];
      }
      return [`--env ${safeBashSingleQuote(`${normalizedKey}=${String(value ?? '')}`)}`];
    });
    return [
      `${cliInvocation} relay host install`,
      `--channel ${safeBashSingleQuote(params.channel ?? 'stable')}`,
      `--mode ${relayRuntimeMode}`,
      ...envArgs,
      ...(relayRuntimeServerBinaryPath
        ? [`--server-binary ${quoteRemotePathWithHomeExpansion(relayRuntimeServerBinaryPath)}`]
        : []),
      '--preserve-active-server',
      '--yes',
      '--json',
    ].join(' ');
  }
  throw new Error(`Unsupported remote bootstrap command: ${params.label satisfies never}`);
}
