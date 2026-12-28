import { stripAnsi } from '../../output/stripAnsi.js';
import type { MachineAdminAccessV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import type { PublicReleaseRingLabel } from '@happier-dev/release-runtime/releaseRings';
import { quoteRemotePathWithHomeExpansion } from '../../ssh/shellQuote.js';
import type { InteractiveSystemTaskContext } from '../interactiveTaskKinds.js';
import type { RemoteBootstrapMachineParams } from '../kinds/remoteSshBootstrapMachineKind.js';
import { SystemTaskExecutionError } from '../runSystemTask.js';
import { prepareDedicatedDaemonBootstrap, type DedicatedDaemonBootstrapExec } from './dedicatedDaemonBootstrap.js';
import { buildDedicatedDaemonAccountCommand, buildDedicatedDaemonInvocationCommand, buildRemoteHappierInvocationCommand, DEDICATED_DAEMON_INSTALL_HOME } from './remoteBootstrapCommandBuilder.js';
import { buildEnsureCurrentUserLingerCommand, readCurrentUserLingerOutcome } from '../../machineSetup/userLinger.js';

/** Installation placement is selected once here; platform adapters supply only IO. */
export type RemoteCliInstallation = Readonly<{
  remoteHomeDir?: string;
  daemonUsername?: 'happier';
  guestCli?: RemoteBootstrapMachineParams['guestCli'];
} & ({ requireHomePayload: true; homeUrl: string } | { requireHomePayload?: false; homeUrl?: undefined })>;

export type RemoteCliInstallTransport = Readonly<{
  exec: DedicatedDaemonBootstrapExec;
  install: (placement: RemoteCliInstallation) => Promise<Readonly<{ binaryPath: string }>>;
}>;

type BootstrapContext = Pick<InteractiveSystemTaskContext, 'taskId' | 'emit' | 'prompt'>;
export type PrepareManagedDedicatedBootstrap = (input: Readonly<{
  binaryPath: string;
  exec: DedicatedDaemonBootstrapExec;
  context: BootstrapContext;
  channel: PublicReleaseRingLabel;
}>) => Promise<void>;

/** The same admitted bootstrap and installer lifecycle serves every SSH transport. */
export async function installRemoteCli(input: Readonly<{
  channel: PublicReleaseRingLabel;
  purpose?: 'personal-home';
  signal?: AbortSignal;
  transport: RemoteCliInstallTransport;
  bootstrap?: Readonly<{
    parsed: Omit<RemoteBootstrapMachineParams, 'ssh'> & { ssh?: RemoteBootstrapMachineParams['ssh'] };
    enrolledMachineId?: string;
    bootstrapInstalled?: true;
    /** Selected by the admitted preset execution when its CLI identity matches. */
    preparedCliPath?: string;
    context?: BootstrapContext;
    createPromptId: () => string;
    prepareManagedBootstrap?: PrepareManagedDedicatedBootstrap;
  }>;
}>): Promise<Readonly<{ binaryPath: string; initialAdminAccess?: MachineAdminAccessV1 }>> {
  const { transport, bootstrap } = input;
  const managedEnrollment = bootstrap?.parsed.managedEnrollment;
  const homeTarget = bootstrap?.parsed.homeTarget;
  if (managedEnrollment && !homeTarget) {
    throw new SystemTaskExecutionError('guest_cli_identity_unavailable', 'Managed installation requires its selected Home URL.');
  }
  const identity = bootstrap?.parsed.enrollmentIdentity;
  let prepare: ((binaryPath: string) => Promise<MachineAdminAccessV1 | void>) | undefined;
  if (bootstrap && identity?.kind === 'dedicatedDaemonUser' && !bootstrap.enrolledMachineId && bootstrap.bootstrapInstalled !== true) {
    const context = bootstrap.context;
    if (!context) throw new SystemTaskExecutionError('managed_enrollment_unavailable', 'Dedicated enrollment requires its admitted bootstrap owner.');
    const parsed = bootstrap.parsed;
    if (parsed.managedEnrollment) {
      const managed = bootstrap.prepareManagedBootstrap;
      if (!managed) throw new SystemTaskExecutionError('managed_enrollment_unavailable', 'Managed enrollment requires its retained bootstrap owner.');
      prepare = binaryPath => managed({ binaryPath, exec: transport.exec, context, channel: input.channel });
    } else {
      if (!context.taskId || !parsed.ssh) throw new SystemTaskExecutionError('managed_enrollment_unavailable', 'Standalone enrollment requires its admitted task.');
      const task = { taskId: context.taskId, enrollmentIdentity: identity, sshTarget: parsed.ssh.target,
        ...(parsed.ssh.port !== undefined ? { sshPort: parsed.ssh.port } : {}),
        ...(parsed.homeTarget?.homeServerIdentityId ? { homeServerIdentityId: parsed.homeTarget.homeServerIdentityId } : {}),
        relayUrl: parsed.relay.relayUrl };
      prepare = binaryPath => prepareDedicatedDaemonBootstrap({ binaryPath, task, channel: input.channel,
        exec: transport.exec, emit: context.emit, prompt: context.prompt, signal: input.signal,
        createPromptId: bootstrap.createPromptId });
    }
    const account = await transport.exec({ command: buildDedicatedDaemonAccountCommand(input.channel), signal: input.signal });
    if (account.status !== 0 && account.stdout.trim() === 'dedicated_identity_unsupported') {
      throw new SystemTaskExecutionError('dedicated_identity_unsupported', 'The dedicated daemon identity requires systemd, loginctl and runuser in a running Linux user-service environment.');
    }
    if (account.status !== 0) throw new SystemTaskExecutionError('dedicated_identity_unconfirmed', 'The dedicated daemon account could not be prepared.');
  }
  // A Home that this setup creates on the host does not run yet, so it cannot name its CLI.
  const homeUrl = homeTarget?.applicationUrl
    ?? (bootstrap?.parsed.relayRuntime?.enabled ? undefined : bootstrap?.parsed.relay.relayUrl);
  // Standalone alpha setup follows the App's release even when joining an older Home.
  const sourcePlacement: RemoteCliInstallation = homeUrl && (managedEnrollment || input.channel !== 'alpha')
    ? { requireHomePayload: true, homeUrl,
      ...(managedEnrollment && bootstrap?.parsed.guestCli ? { guestCli: bootstrap.parsed.guestCli } : {}) } : {};
  const preparedCliPath = bootstrap?.preparedCliPath;
  let inherited: Readonly<{ binaryPath: string }> | undefined;
  if (preparedCliPath) {
    const path = quoteRemotePathWithHomeExpansion(preparedCliPath);
    const probe = `test -f ${path} && test -x ${path}`;
    const result = await transport.exec({
      command: identity?.kind === 'dedicatedDaemonUser' ? buildDedicatedDaemonInvocationCommand(probe, input.channel) : probe,
      signal: input.signal,
    });
    input.signal?.throwIfAborted();
    if (result.status === 0) inherited = { binaryPath: preparedCliPath };
  }
  const installed = inherited ?? await transport.install({
    ...sourcePlacement,
    ...(identity?.kind === 'dedicatedDaemonUser' ? {
      remoteHomeDir: DEDICATED_DAEMON_INSTALL_HOME, daemonUsername: 'happier' as const,
    } : {}),
  });
  if (input.purpose === 'personal-home') {
    // Released CLIs can dispatch an unrecognized command as an Agent session.
    // Root help exits before dispatch and lists the installed command surface.
    const help = await transport.exec({
      command: buildRemoteHappierInvocationCommand({ binaryPath: installed.binaryPath, channel: input.channel, args: ['--help'] }),
      signal: input.signal,
    });
    if (help.status !== 0 || !/^[ \t]+happier home(?:[ \t]{2,}|[ \t]*\r?$)/mu.test(stripAnsi(help.stdout))) {
      throw new SystemTaskExecutionError('remote_cli_update_required',
        'The selected release does not support Personal Home commands on the SSH host. Update the remote Happier CLI and try again.');
    }
  }
  const initialAdminAccess = await prepare?.(installed.binaryPath);
  // The dedicated bootstrap enables linger for its own account. Any other enrolling
  // account's user service would stop when this SSH session ends without it.
  if (bootstrap && identity?.kind !== 'dedicatedDaemonUser' && bootstrap.parsed.serviceMode !== 'none') {
    const linger = await transport.exec({ command: buildEnsureCurrentUserLingerCommand(), signal: input.signal });
    const outcome = readCurrentUserLingerOutcome(linger.stdout);
    if (outcome !== 'linger_enabled' && outcome !== 'linger_not_applicable') {
      throw new SystemTaskExecutionError('daemon_service_not_ready',
        'The background service would stop when this SSH session ends: lingering could not be enabled for this account. '
        + 'Run "sudo loginctl enable-linger <user>" on the machine, or enroll with a dedicated daemon user.');
    }
  }
  return initialAdminAccess && initialAdminAccess.mode !== 'none'
    ? { ...installed, initialAdminAccess }
    : installed;
}
