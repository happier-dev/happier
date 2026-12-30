import type { CommandContext } from '@/cli/commandRegistry';
import { wantsJson, printJsonEnvelope, writeJsonStdout } from '@/cli/output/jsonEnvelope';
import { cmd, createOutputBuilder, errorFrame, ok, warn } from '@happier-dev/cli-common/output';
import type { ResolvedHomeTarget } from '@happier-dev/cli-common/homeTarget';
import type { PublicReleaseRingLabel } from '@happier-dev/release-runtime/releaseRings';
import type { parseCliHomeTargetArgs } from '@/server/homeTargetCliArgs';
import type { SystemTaskEvent, SystemTaskJsonObject, SystemTaskResult, SystemTaskSpec } from '@happier-dev/protocol';

import { showMachineHelp } from './machine/help';
import type { CliSystemTasksRunnerAdapter } from './systemTaskCliRunner';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

export type MachineCommandDeps = Readonly<{
  createRunner: () => CliSystemTasksRunnerAdapter;
  readRelaySelection: () => Readonly<{
    relayUrl: string;
    webappUrl: string;
  }>;
  resolveHomeTarget: () => Promise<ResolvedHomeTarget>;
  parseHomeTargetArgs: typeof parseCliHomeTargetArgs;
  promptInput: (prompt: string) => Promise<string>;
  promptSecret: (prompt: string) => Promise<string>;
  isInteractiveTerminal: () => boolean;
  sleep: (ms: number) => Promise<void>;
}>;

function createLazyDefaultRunner(): CliSystemTasksRunnerAdapter {
  let runnerPromise: Promise<ReturnType<typeof import('@/capabilities/systemTasks/liveSystemTasksRunner').getLiveSystemTasksRunnerAdapter>> | null = null;
  const getRunner = async () => {
    runnerPromise ??= import('@/capabilities/systemTasks/liveSystemTasksRunner')
      .then((mod) => mod.getLiveSystemTasksRunnerAdapter());
    return await runnerPromise;
  };
  return {
    start: async (params) => await (await getRunner()).start(params as never) as Readonly<{ taskId: string }>,
    poll: async (params) => await (await getRunner()).poll(params as never) as Readonly<{
      events: SystemTaskEvent[];
      nextCursor: number;
      result: SystemTaskResult | null;
      pendingPrompt: Readonly<{ kind: string; data: SystemTaskJsonObject }> | null;
    }>,
    respond: async (params) => {
      await (await getRunner()).respond(params as never);
    },
    cancel: async (params) => {
      await (await getRunner()).cancel(params as never);
    },
  };
}

const DEFAULT_DEPS: Omit<MachineCommandDeps, 'readRelaySelection' | 'isInteractiveTerminal'> = {
  createRunner: createLazyDefaultRunner,
  resolveHomeTarget: async () => await (await import('@/server/homeTarget')).resolveCurrentCliHomeTarget(),
  parseHomeTargetArgs: async (...args) => await (await import('@/server/homeTargetCliArgs')).parseCliHomeTargetArgs(...args),
  promptInput: async (...args) => await (await import('@/terminal/prompts/promptInput')).promptInput(...args),
  promptSecret: async (...args) => await (await import('@/terminal/prompts/promptSecret')).promptSecret(...args),
  sleep: async (ms) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  },
};

class MachineUsageError extends Error {}

function takeFlagValue(args: string[], name: string): { value: string | null; rest: string[] } {
  const rest: string[] = [];
  let value: string | null = null;

  for (let index = 0; index < args.length; index += 1) {
    const current = String(args[index] ?? '');
    if (current === name) {
      const next = String(args[index + 1] ?? '');
      if (!next || next.startsWith('--')) {
        throw new MachineUsageError(`Missing value for ${name}`);
      }
      value = next;
      index += 1;
      continue;
    }
    if (current.startsWith(`${name}=`)) {
      const next = current.slice(`${name}=`.length);
      if (!next) {
        throw new MachineUsageError(`Missing value for ${name}`);
      }
      value = next;
      continue;
    }
    rest.push(current);
  }

  return { value, rest };
}

function takeFlag(args: string[], name: string): { present: boolean; rest: string[] } {
  const rest = args.filter((entry) => entry !== name);
  return {
    present: rest.length !== args.length,
    rest,
  };
}

function normalizeServiceMode(raw: string | null): 'user' | 'none' {
  return String(raw ?? '').trim().toLowerCase() === 'none' ? 'none' : 'user';
}

function normalizeRelayRuntimeMode(raw: string | null): 'user' | 'system' {
  return String(raw ?? '').trim().toLowerCase() === 'system' ? 'system' : 'user';
}

function normalizeSshAuth(raw: string | null): 'agent' | 'keyfile' | 'password' | null {
  const text = String(raw ?? '').trim().toLowerCase();
  if (!text) return null;
  if (text === 'agent' || text === 'keyfile' || text === 'password') {
    return text;
  }
  throw new MachineUsageError(`Unsupported SSH auth mode: ${raw}`);
}

async function normalizeTaskChannel(args: readonly string[]): Promise<PublicReleaseRingLabel> {
  const { resolveManagedCliReleaseChannelSync } = await import('@happier-dev/cli-common/firstPartyRuntime');
  return resolveManagedCliReleaseChannelSync({
    args,
    argv: process.argv,
    invokedPath: process.argv[1] ?? '',
    processEnv: process.env,
  }).label;
}

async function buildMachineSetupSpec(params: Readonly<{
  args: string[];
  interactive: boolean;
  promptInput: MachineCommandDeps['promptInput'];
  homeTarget: ResolvedHomeTarget;
  relaySelection: Readonly<{
    relayUrl: string;
    webappUrl: string;
  }>;
}>) {
  let args = [...params.args];
  const json = takeFlag(args, '--json');
  args = json.rest;
  const preview = takeFlag(args, '--preview');
  args = preview.rest;
  const dev = takeFlag(args, '--dev');
  args = dev.rest;
  const channel = takeFlagValue(args, '--channel');
  args = channel.rest;
  const ssh = takeFlagValue(args, '--ssh');
  args = ssh.rest;
  const sshUser = takeFlagValue(args, '--ssh-user');
  args = sshUser.rest;
  const sshHost = takeFlagValue(args, '--ssh-host');
  args = sshHost.rest;
  const sshPort = takeFlagValue(args, '--ssh-port');
  args = sshPort.rest;
  if (!ssh.value && !sshHost.value) {
    throw new MachineUsageError('Missing required flag: --ssh <user@host> or --ssh-host <host>.');
  }
  if (ssh.value && (sshUser.value || sshHost.value)) {
    throw new MachineUsageError('Do not combine --ssh with --ssh-user/--ssh-host.');
  }
  const { buildSshTarget, parseSshTarget } = await import('@happier-dev/cli-common/systemTasks');
  const parsedLegacyTarget = parseSshTarget(ssh.value ?? '');
  const parsedHostTarget = parseSshTarget(sshHost.value ?? '');
  const sshTargetUsername = ssh.value
    ? parsedLegacyTarget.username
    : (sshUser.value?.trim() || parsedHostTarget.username);
  const sshTargetHost = ssh.value
    ? parsedLegacyTarget.host
    : (parsedHostTarget.host || sshHost.value?.trim() || '');
  const normalizedSshTarget = buildSshTarget({
    username: sshTargetUsername,
    host: sshTargetHost,
  });
  if (!normalizedSshTarget) {
    throw new MachineUsageError('Missing required SSH host.');
  }
  if (ssh.value) {
    const sshTargetAfterUser = normalizedSshTarget.includes('@')
      ? normalizedSshTarget.slice(normalizedSshTarget.lastIndexOf('@') + 1)
      : normalizedSshTarget;
    if (/\]:\d+$/.test(sshTargetAfterUser)) {
      throw new MachineUsageError('SSH target does not support specifying a port in --ssh. Use --ssh-config-file to set Port.');
    }
    const sshTargetHostParts = sshTargetAfterUser.split(':');
    if (sshTargetHostParts.length === 2 && /^\d+$/.test(sshTargetHostParts[1] ?? '')) {
      throw new MachineUsageError('SSH target does not support specifying a port in --ssh. Use --ssh-config-file to set Port.');
    }
  }
  const sshPortText = sshPort.value?.trim() ?? '';
  let normalizedPort: number | undefined;
  if (sshPortText) {
    const parsedPort = Number.parseInt(sshPortText, 10);
    if (!Number.isInteger(parsedPort) || parsedPort <= 0) {
      throw new MachineUsageError('Missing or invalid value for --ssh-port');
    }
    normalizedPort = parsedPort;
  }

  const identityFile = takeFlagValue(args, '--identity-file');
  args = identityFile.rest;
  const sshAuth = takeFlagValue(args, '--ssh-auth');
  args = sshAuth.rest;
  const sshConfigFile = takeFlagValue(args, '--ssh-config-file');
  args = sshConfigFile.rest;
  const knownHostsPath = takeFlagValue(args, '--known-hosts-path');
  args = knownHostsPath.rest;
  const trustedHostKey = takeFlagValue(args, '--trusted-host-key');
  args = trustedHostKey.rest;
  const serviceMode = takeFlagValue(args, '--service-mode');
  args = serviceMode.rest;
  const role = takeFlagValue(args, '--role');
  args = role.rest;
  const adminAccess = takeFlagValue(args, '--admin-access');
  args = adminAccess.rest;
  const administrator = takeFlagValue(args, '--administrator');
  args = administrator.rest;
  const relayRuntimeMode = takeFlagValue(args, '--relay-runtime-mode');
  args = relayRuntimeMode.rest;
  const installRelayRuntime = takeFlag(args, '--install-relay-runtime');
  args = installRelayRuntime.rest;
  const requireLocalApproval = takeFlag(args, '--require-local-approval');
  args = requireLocalApproval.rest;
  if (args.length > 0) {
    throw new MachineUsageError(`Unknown machine enroll arguments: ${args.join(' ')}`);
  }

  const explicitSshAuth = normalizeSshAuth(sshAuth.value);
  if (explicitSshAuth === 'password' && identityFile.value?.trim()) {
    throw new MachineUsageError('--ssh-auth=password cannot be combined with --identity-file.');
  }
  if (explicitSshAuth === 'keyfile' && !identityFile.value?.trim()) {
    throw new MachineUsageError('--ssh-auth=keyfile requires --identity-file <path>.');
  }
  const sshAuthMode = explicitSshAuth ?? (identityFile.value && identityFile.value.trim() ? 'keyfile' : 'agent');
  const [{ normalizeTrustedHostKeyFlag }, { ManagedMachineEnrollmentIdentityV1Schema }, { createTransferableHomeTargetInput }] = await Promise.all([
    import('./sshHostTrustPrompt'),
    import('@happier-dev/protocol/machines/managed/managedMachineV1'),
    import('@happier-dev/cli-common/homeTarget'),
  ]);
  const guestTarget = createTransferableHomeTargetInput(params.homeTarget);
  const normalizedTrustedHostKey = normalizeTrustedHostKeyFlag(trustedHostKey.value);
  const selectedRole = role.value?.trim() ?? 'personal';
  const dedicated = selectedRole === 'server' || selectedRole === 'deployTarget';
  if (dedicated && serviceMode.value !== null) {
    throw new MachineUsageError('Dedicated servers use a user service. Do not combine --role server/deployTarget with --service-mode.');
  }
  if (!dedicated && (adminAccess.value !== null || administrator.value !== null)) {
    throw new MachineUsageError('--admin-access and --administrator require --role server or --role deployTarget.');
  }
  const selectedAdminAccess = adminAccess.value?.trim() ?? 'ask';
  let administratorUsername = administrator.value?.trim()
    || (selectedAdminAccess === 'ask' ? sshTargetUsername : undefined);
  if (dedicated && selectedAdminAccess === 'ask' && administrator.value === null && params.interactive
    && (!administratorUsername || administratorUsername.toLowerCase() === 'root')) {
    administratorUsername = (await params.promptInput('Name a non-root administrator for Ask access (or cancel and choose --admin-access preauthorized/none): ')).trim();
  }
  const enrollmentIdentity = ManagedMachineEnrollmentIdentityV1Schema.parse(dedicated
    ? { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user', role: selectedRole,
        adminAccessAtCreation: selectedAdminAccess,
        ...(administratorUsername ? { administrator: { username: administratorUsername } } : {}) }
    : selectedRole === 'sandbox' ? { kind: 'guestProcess', role: selectedRole }
      : { kind: 'existingUser', role: selectedRole });
  if (enrollmentIdentity.kind === 'dedicatedDaemonUser' && enrollmentIdentity.adminAccessAtCreation === 'ask' && !params.interactive) {
    throw new MachineUsageError('Ask administrator access requires an interactive terminal. Choose --admin-access preauthorized or --admin-access none for headless or JSON enrollment.');
  }

  return {
    protocolVersion: 1,
    kind: 'remote.ssh.bootstrapMachine.v1',
    params: {
      ssh: {
        target: normalizedSshTarget,
        ...(typeof normalizedPort === 'number' ? { port: normalizedPort } : {}),
        auth: sshAuthMode,
        ...(sshAuthMode === 'keyfile' ? { identityFile: identityFile.value!.trim() } : {}),
        ...(sshConfigFile.value?.trim() ? { sshConfigFile: sshConfigFile.value.trim() } : {}),
        ...(knownHostsPath.value?.trim() ? { knownHostsPath: knownHostsPath.value.trim() } : {}),
        ...(normalizedTrustedHostKey ? { trustedHostKey: normalizedTrustedHostKey } : {}),
      },
      relay: {
        relayUrl: params.homeTarget.applicationUrl,
        webappUrl: params.homeTarget.homeServerIdentityId
          ? params.homeTarget.webappUrl
          : params.relaySelection.webappUrl,
        // This computer may reach the Home by an address of its own; the other computer gets the Home's address.
        ...(guestTarget.kind === 'https_url' && guestTarget.url !== params.homeTarget.applicationUrl
          ? { publicRelayUrl: guestTarget.url } : {}),
      },
      homeTarget: params.homeTarget,
      enrollmentIdentity,
      ...(requireLocalApproval.present ? { requireLocalApproval: true } : {}),
      channel: await normalizeTaskChannel([
        ...(preview.present ? ['--preview'] : []),
        ...(dev.present ? ['--dev'] : []),
        ...(channel.value ? [`--channel=${channel.value}`] : []),
      ]),
      serviceMode: normalizeServiceMode(serviceMode.value),
      knownHostsMode: 'app',
      ...(installRelayRuntime.present
        ? {
            relayRuntime: {
              enabled: true,
              mode: normalizeRelayRuntimeMode(relayRuntimeMode.value),
              switchRelayUrl: true,
            },
          }
        : {}),
    },
  } satisfies SystemTaskSpec;
}

async function formatPromptMessage(prompt: Readonly<{ kind: string; data: SystemTaskJsonObject }>, fallbackMessage = ''): Promise<string> {
  if (prompt.kind === 'auth.approveRemoteProvisioning') {
    const { parseApproveRemoteProvisioningPromptData } = await import('@happier-dev/protocol/system/tasks/promptPayloadContracts');
    const parsed = parseApproveRemoteProvisioningPromptData(prompt.data);
    return [
      fallbackMessage || 'Approve remote machine pairing?',
      parsed.publicKey ? `Public key: ${parsed.publicKey}` : '',
    ].filter(Boolean).join('\n');
  }

  return fallbackMessage || `Task requires input: ${prompt.kind}`;
}

async function resolvePromptAnswer(params: Readonly<{
  prompt: Readonly<{ kind: string; data: SystemTaskJsonObject }>;
  interactive: boolean;
  assumeYes: boolean;
  promptInput: (prompt: string) => Promise<string>;
  promptSecret: (prompt: string) => Promise<string>;
  /** The task's own prompt message, before command-local formatting. */
  eventMessage: string;
}>): Promise<unknown> {
  const {
    answerRemoteBackgroundServiceReplacementPrompt,
    answerSshHostTrustPrompt,
    isSshHostTrustPromptKind,
  } = await import('./sshHostTrustPrompt');
  // Host identity is decided by the one CLI prompt policy `happier home` also
  // uses, so `--yes` cannot mean "trust a changed key" on one command and
  // "refuse it" on another.
  if (isSshHostTrustPromptKind(params.prompt.kind)) {
    if (!params.assumeYes && !params.interactive) {
      throw new Error('Non-interactive mode requires --yes for setup prompts.');
    }
    const { promptConfirmYesNo } = await import('@/terminal/prompts/promptConfirmYesNo');
    return await answerSshHostTrustPrompt({
      prompt: { kind: params.prompt.kind, data: params.prompt.data },
      assumeYes: params.assumeYes,
      interactive: params.interactive,
      message: params.eventMessage,
      confirm: async (message) => await promptConfirmYesNo(`${message}\nTrust this host key?`, {
        default: 'no',
        promptInputFn: params.promptInput,
      }),
    });
  }

  // Replacement is decided by the one CLI replacement policy `happier home
  // create` also uses; machine setup's documented `--yes` replaces.
  if (params.prompt.kind === 'daemon.replaceRemoteBackgroundServices') {
    if (!params.assumeYes && !params.interactive) {
      throw new Error('Non-interactive mode requires --yes for setup prompts.');
    }
    const { promptConfirmYesNo } = await import('@/terminal/prompts/promptConfirmYesNo');
    return await answerRemoteBackgroundServiceReplacementPrompt({
      data: params.prompt.data,
      assumeYes: params.assumeYes,
      assumeYesMeans: 'replace',
      interactive: params.interactive,
      message: params.eventMessage,
      confirm: async (message) => await promptConfirmYesNo(message, {
        default: 'no',
        promptInputFn: params.promptInput,
      }),
    });
  }

  const message = await formatPromptMessage(params.prompt, params.eventMessage);
  if (params.prompt.kind === 'ssh.password') {
    if (!params.interactive) {
      throw new Error('Non-interactive mode requires an interactive terminal for SSH password auth.');
    }
    const password = await params.promptSecret(`${message}\nSSH password: `);
    return { password };
  }
  if (params.prompt.kind === 'administrator.establish') {
    if (!params.interactive) {
      throw new Error('Administrator establishment requires an interactive terminal.');
    }
    const password = await params.promptSecret(`${message}\nPassword for the new administrator account: `);
    return { password };
  }

  if (params.assumeYes) {
    if (params.prompt.kind === 'auth.approveRemoteProvisioning') {
      return { approved: true };
    }
    return {};
  }

  if (!params.interactive) {
    throw new Error('Non-interactive mode requires --yes for setup prompts.');
  }

  if (params.prompt.kind === 'auth.approveRemoteProvisioning') {
    const { promptConfirmYesNo } = await import('@/terminal/prompts/promptConfirmYesNo');
    const approved = await promptConfirmYesNo(`${message}\nApprove pairing?`, {
      default: 'no',
      promptInputFn: params.promptInput,
    });
    return { approved };
  }
  await params.promptInput(`${message}\nPress Enter to continue...`);
  return {};
}

function printHumanEvent(event: SystemTaskEvent): void {
  if (event.type === 'prompt') {
    return;
  }
  if (event.message) {
    console.log(event.message);
    return;
  }
  if (event.stepId) {
    console.log(event.stepId);
  }
}

async function runEnrollSubcommand(argsRaw: string[], deps: Partial<MachineCommandDeps>): Promise<void> {
  const effectiveCreateRunner = deps.createRunner ?? DEFAULT_DEPS.createRunner;
  const effectiveParseHomeTargetArgs = deps.parseHomeTargetArgs ?? DEFAULT_DEPS.parseHomeTargetArgs;
  const effectivePromptInput = deps.promptInput ?? DEFAULT_DEPS.promptInput;
  const effectivePromptSecret = deps.promptSecret ?? DEFAULT_DEPS.promptSecret;
  const effectiveSleep = deps.sleep ?? DEFAULT_DEPS.sleep;
  const effectiveIsInteractiveTerminal = deps.isInteractiveTerminal
    ?? (await import('@/terminal/prompts/promptInput')).isInteractiveTerminal;
  const testRelaySelection = deps.readRelaySelection?.();
  const effectiveResolveHomeTarget = deps.resolveHomeTarget
    ?? (testRelaySelection
      ? async () => await (await import('@/server/homeTarget')).resolveCliHomeTarget({
          kind: 'https_url',
          url: testRelaySelection.relayUrl,
        })
      : DEFAULT_DEPS.resolveHomeTarget);
  const parsedTargetArgs = await effectiveParseHomeTargetArgs(argsRaw);
  let args = parsedTargetArgs.rest;
  const yes = takeFlag(args, '--yes');
  args = yes.rest;
  const json = wantsJson(args);
  const homeTarget = parsedTargetArgs.target
    ? await (await import('@/server/homeTarget')).resolveCliHomeTarget(parsedTargetArgs.target)
    : await effectiveResolveHomeTarget();
  const relaySelection = testRelaySelection ?? await (async () => {
    const { configuration } = await import('@/configuration');
    return {
      relayUrl: configuration.serverUrl,
      webappUrl: configuration.webappUrl,
    };
  })();
  const spec = await buildMachineSetupSpec({
    args,
    interactive: effectiveIsInteractiveTerminal() && !json,
    promptInput: effectivePromptInput,
    homeTarget,
    relaySelection,
  });
  if (!json && spec.params.enrollmentIdentity.kind === 'dedicatedDaemonUser'
    && spec.params.enrollmentIdentity.adminAccessAtCreation === 'none') {
    console.log(warn('With no administrator access, later administrator work requires an administrator terminal or console recovery.'));
  }
  const runner = effectiveCreateRunner();
  const { runSystemTaskToCompletion } = await import('./systemTaskCliRunner');
  const result = await runSystemTaskToCompletion({
    runner,
    spec,
    sleep: effectiveSleep,
    onEvent: async (event) => {
      if (event.type === 'prompt') {
        if (json) {
          await writeJsonStdout(event);
        }
        return;
      }
      if (json) {
        await writeJsonStdout(event);
        return;
      }
      printHumanEvent(event);
    },
    onPrompt: async (prompt, eventMessage) => await resolvePromptAnswer({
      prompt,
      interactive: effectiveIsInteractiveTerminal() && !json,
      assumeYes: yes.present,
      promptInput: effectivePromptInput,
      promptSecret: effectivePromptSecret,
      eventMessage,
    }),
  });
  if (json) {
    await writeJsonStdout(result);
    if (!result.ok) {
      process.exitCode = typeof process.exitCode === 'number' && process.exitCode > 1 ? process.exitCode : 1;
    }
    return;
  }

  if (!result.ok) {
    throw Object.assign(new Error(result.error.message), {
      code: result.error.code,
    });
  }

  const data = (result.data ?? {}) as {
    machineId?: unknown;
    relayRuntime?: { relayUrl?: unknown } | null;
  };
  const details: Array<{ label: string; value: string }> = [];
  if (typeof data.machineId === 'string' && data.machineId.trim()) {
    details.push({ label: 'Machine ID', value: data.machineId.trim() });
  }
  const relayRuntimeUrl = typeof data.relayRuntime?.relayUrl === 'string'
    ? data.relayRuntime.relayUrl.trim()
    : '';
  if (relayRuntimeUrl) {
    details.push({ label: 'Remote relay URL', value: relayRuntimeUrl });
  }
  const relayRuntimeIsLoopback = relayRuntimeUrl
    ? (await import('@/server/serverUrlClassification')).isLoopbackServerHost(relayRuntimeUrl)
    : false;
  const out = createOutputBuilder();
  out.line(ok('Remote machine ready.'));
  if (details.length > 0) {
    out.definitionList(details, { indent: '  ' });
  }
  if (relayRuntimeUrl) {
    if (relayRuntimeIsLoopback) {
      out.blank();
      out.line(warn('The remote relay URL is a loopback address and is only reachable from the remote machine.'));
      out.line('  Set up remote access (Tailscale/Cloudflare/reverse proxy) before switching other devices to it.');
    } else {
      out.line(`  Switch this computer to it with: ${cmd(`${readCliToolName()} relay set ${relayRuntimeUrl} --use`)}`);
    }
  }
  console.log(out.render());
}

export async function handleMachineCommand(args: string[], deps: Partial<MachineCommandDeps> = {}): Promise<void> {
  const json = wantsJson(args);
  const subcommand = args[0];

  try {
    if (!subcommand || subcommand === 'help' || subcommand === '--help' || subcommand === '-h') {
      showMachineHelp();
      return;
    }

    if (subcommand !== 'enroll' && subcommand !== 'setup') {
      throw new MachineUsageError(`Unknown machine subcommand: ${subcommand}`);
    }

    await runEnrollSubcommand(args.slice(1), deps);
  } catch (error) {
    if (json) {
      const { mapUnknownErrorToControlError } = await import('@/cli/control/controlErrorMapping');
      const mapped = mapUnknownErrorToControlError(error);
      await printJsonEnvelope(
        {
          ok: false,
          kind: subcommand === 'setup' ? 'machine_setup' : 'machine_enroll',
          error: { code: mapped.code, ...(mapped.message ? { message: mapped.message } : {}) },
        },
        { exitCode: mapped.unexpected ? 2 : 1 },
      );
      return;
    }

    console.error(errorFrame(error instanceof Error ? error.message : 'Unknown error'));
    if (error instanceof MachineUsageError) showMachineHelp();
    if (process.env.DEBUG) {
      console.error(error);
    }
    process.exitCode = typeof process.exitCode === 'number' && process.exitCode > 1 ? process.exitCode : 1;
  }
}

export async function handleMachineCliCommand(context: CommandContext): Promise<void> {
  await handleMachineCommand(context.args.slice(1));
}
