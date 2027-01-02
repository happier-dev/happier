import type { CommandContext } from '@/cli/commandRegistry';
import { printJsonEnvelope, wantsJson, writeJsonStdout } from '@/cli/output/jsonEnvelope';
import { resolveAbsolutePathFromWorkingDirectory } from '@/utils/path/expandHomeDirPath';
import { isInteractiveTerminal, promptInput } from '@/terminal/prompts/promptInput';
import { promptConfirmYesNo } from '@/terminal/prompts/promptConfirmYesNo';
import { randomUUID } from 'node:crypto';
import {
  createOutputBuilder,
  errorFrame,
} from '@happier-dev/cli-common/output';
import type {
  parseRemotePersonalHomeApprovalInput,
  PersonalHomeRuntimeTarget,
  RelayRuntimeTaskChannel,
  PersonalHomeCreateProgressReporter,
} from '@happier-dev/cli-common/systemTasks';
import type {
  cleanupPersonalHomeRelocationUpload,
  consumePersonalHomeRelocationUpload,
  preparePersonalHomeRelocationUpload,
  PersonalHomeRelocationSourceResult,
} from '@happier-dev/cli-common/firstPartyRuntime';
import { SYSTEM_TASK_PROTOCOL_VERSION } from '@happier-dev/protocol/system/tasks/spec';
import { listPublicReleaseRingLabels, type PublicReleaseRingLabel } from '@happier-dev/release-runtime/releaseRings';
import type { SystemTaskEvent, SystemTaskJsonObject, SystemTaskJsonValue, SystemTaskSpec, HomeConnectionDescriptorV1 } from '@happier-dev/protocol';

import { type CliSystemTasksRunnerAdapter, runSystemTaskToCompletion } from './systemTaskCliRunner';
import type { CliDirectHomeQrResult } from '@/auth/directHomeQr/runCliDirectHomeQr';
import { AccountServiceContentKeyMissingError } from '@/auth/accountService/accountServiceContentKey';
import type { CliHomeLinkResult, CliHomeLinkUnavailableReason, linkCliHomeToAccountService } from '@/auth/accountService/linkCliHomeToAccountService';
import type { CliAccountServiceSelectionAuthority } from '@/auth/accountService/cliAccountServiceSession';
import type { resolveCliSelectedAccountServicePresentation } from '@/auth/accountService/cliAccountServicePresentation';
import { getRestoreOutcomeFailure } from '@/capabilities/systemTasks/relayRuntime/personalHomeRestoreOutcome';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

type PersonalHomePurpose = Readonly<{
  kind: 'personal-home';
  canonicalServerUrl: string;
}>;

type PersonalHomeRelocationRecovery =
  | Readonly<{ status: 'none' }>
  | Readonly<{ status: 'ambiguous' }>
  | Readonly<{
      status: 'recovery_available';
      operationId: string;
      destinationMachineId: string;
      sourceDescriptorRevision: number;
      primaryAction: 'finish_move';
      secondaryAction?: 'return_to_source';
    }>;

export type PersonalHomeCreateResult = Readonly<{
  status: 'complete';
  profileId?: string;
  homeServerIdentityId: string;
  canonicalServerUrl: string;
  accountCreated: boolean;
  channel: RelayRuntimeTaskChannel;
  mode: 'user' | 'system';
  descriptor?: HomeConnectionDescriptorV1;
  accountServiceLink: HomePostCreateLinkResult;
  invokingClientEnrollment?: Readonly<{ kind: 'enrolled' | 'failed' | 'not_requested' }>;
  pairing?: HomePairDeviceResult;
}>;

export type HomePairDeviceResult = CliDirectHomeQrResult;
const HOME_MOVE_STEP_TEXT: Readonly<Record<string, string>> = {
  'personal_home.preflight': 'Checking both computers',
  'personal_home.stopping_source': 'Stopping the Home on this computer',
  'personal_home.creating_final_backup': 'Backing up the Home',
  'personal_home.staging_destination': 'Restoring the Home on the other computer',
  'personal_home.quarantining_source': 'Setting the old Home aside',
  'personal_home.returning_to_source': 'Returning to the original Home',
  'personal_home.publishing_destination': 'Switching to the new computer',
  'personal_home.finishing_move': 'Starting the Home on the new computer',
};

type RemoteHomePairingResult = HomePairDeviceResult | Readonly<{ kind: 'not_requested' }>;

export type HomeLinkAccountResult = CliHomeLinkResult;

/** What stopping delegated sign-in for one Home can answer. */
export type HomeUnlinkAccountResult =
  | Readonly<{ kind: 'unlinked'; homeServerIdentityId: string; issuerServerIdentityId: string }>
  | Readonly<{ kind: 'unavailable'; reason: CliHomeLinkUnavailableReason }>
  | Readonly<{ kind: 'cancelled' | 'failed' }>;

export type HomePostCreateLinkResult = HomeLinkAccountResult | Readonly<{
  kind: 'not_requested' | 'unable_to_attempt';
}>;

export type HomeCommandDeps = Readonly<{
  createRunner: (runtime: Readonly<{
    channel: PublicReleaseRingLabel;
    mode: 'user' | 'system';
  }>) => CliSystemTasksRunnerAdapter;
  resolvePath: (value: string) => string | null;
  isInteractiveTerminal: () => boolean;
  promptInput: (prompt: string, options?: Readonly<{ signal?: AbortSignal }>) => Promise<string>;
  sleep: (ms: number) => Promise<void>;
  resolveDefaultChannel: () => PublicReleaseRingLabel;
  resolveSelectedAccountServicePresentation?: typeof resolveCliSelectedAccountServicePresentation;
  readApprovalInput?: () => Promise<string>;
  prepareRelocationUpload?: typeof preparePersonalHomeRelocationUpload;
  consumeRelocationUpload?: typeof consumePersonalHomeRelocationUpload;
  cleanupRelocationUpload?: typeof cleanupPersonalHomeRelocationUpload;
  createPersonalHome?: (runtime: PersonalHomeRuntimeTarget, options?: Readonly<{
    allowErasedRuntimeRecreate?: boolean;
    signal?: AbortSignal;
    onEvent?: PersonalHomeCreateProgressReporter;
  }>) => Promise<Readonly<{
    profileId: string;
    homeServerIdentityId: string;
    canonicalServerUrl: string;
    accountCreated: boolean;
    descriptor?: HomeConnectionDescriptorV1;
  }>>;
  reconcileCreatedHome?: (profileId: string, options?: Readonly<{
    quiet: boolean;
    signal?: AbortSignal;
    onEvent?: PersonalHomeCreateProgressReporter;
    replaceServices?: boolean;
    switchChannel?: boolean;
  }>) => Promise<void>;
  pairDevice?: (input: Readonly<{
    profileRef?: string;
    copyLink: boolean;
    signal?: AbortSignal;
    onInvite?: (input: Readonly<{ link: string }>) => void;
  }>) => Promise<HomePairDeviceResult>;
  linkAccount?: typeof linkCliHomeToAccountService;
  unlinkAccount?: (input: Readonly<{
    homeServerIdentityId?: string;
    signal?: AbortSignal;
  }>) => Promise<HomeUnlinkAccountResult>;
  createRelocationOperationId?: () => string;
  /** The Home named for this command, or the active one. */
  readRelocationSourceProfile?: (profileId?: string) => Promise<Readonly<{
    profileId: string;
    name: string;
    descriptor: HomeConnectionDescriptorV1;
  }>>;
  publishRelocationDescriptor?: (input: Readonly<{
    profileId: string;
    descriptor: HomeConnectionDescriptorV1;
  }>) => Promise<HomeConnectionDescriptorV1>;
  readRelocationDescriptor?: (input: Readonly<{
    profileId: string;
    homeServerIdentityId: string;
  }>) => Promise<HomeConnectionDescriptorV1 | null>;
}>;

const DEFAULT_DEPS: HomeCommandDeps = {
  createRunner: (runtime) => {
    let runnerPromise: Promise<ReturnType<typeof import('@/capabilities/systemTasks/liveSystemTasksRunner').getLiveSystemTasksRunnerAdapter>> | null = null;
    const getRunner = async () => {
      runnerPromise ??= import('@/capabilities/systemTasks/liveSystemTasksRunner')
        .then((mod) => mod.getLiveSystemTasksRunnerAdapter({ personalHomeRuntime: runtime }));
      return await runnerPromise;
    };
    return {
      start: async (params) => await (await getRunner()).start(params as never) as Readonly<{ taskId: string }>,
      poll: async (params) => await (await getRunner()).poll(params as never) as Awaited<ReturnType<CliSystemTasksRunnerAdapter['poll']>>,
      respond: async (params) => await (await getRunner()).respond(params as never),
      cancel: async (params) => await (await getRunner()).cancel(params as never),
    };
  },
  resolvePath: resolveAbsolutePathFromWorkingDirectory,
  isInteractiveTerminal,
  promptInput,
  sleep: async (ms) => await new Promise((resolve) => setTimeout(resolve, ms)),
  resolveDefaultChannel: () => 'stable',
  resolveSelectedAccountServicePresentation: async (...args) => {
    const { resolveCliSelectedAccountServicePresentation } = await import('@/auth/accountService/cliAccountServicePresentation');
    return await resolveCliSelectedAccountServicePresentation(...args);
  },
  readApprovalInput: async () => {
    process.stdin.setEncoding('utf8');
    let input = '';
    for await (const chunk of process.stdin) input += String(chunk);
    return input;
  },
  prepareRelocationUpload: async (...args) => (
    await import('@happier-dev/cli-common/firstPartyRuntime')
  ).preparePersonalHomeRelocationUpload(...args),
  consumeRelocationUpload: async (...args) => (
    await import('@happier-dev/cli-common/firstPartyRuntime')
  ).consumePersonalHomeRelocationUpload(...args),
  cleanupRelocationUpload: async (...args) => (
    await import('@happier-dev/cli-common/firstPartyRuntime')
  ).cleanupPersonalHomeRelocationUpload(...args),
  createPersonalHome: async (...args) => (
    await import('./home/createLocalPersonalHome')
  ).createLocalPersonalHome(...args),
  reconcileCreatedHome: async (...args) => (
    await import('./home/createLocalPersonalHome')
  ).reconcileCreatedPersonalHome(...args),
  pairDevice: async (...args) => (
    await import('@/auth/directHomeQr/runCliDirectHomeQr')
  ).runCliDirectHomeQr(...args),
  linkAccount: async (...args) => (
    await import('@/auth/accountService/linkCliHomeToAccountService')
  ).linkCliHomeToAccountService(...args),
  unlinkAccount: async (...args) => (
    await import('@/auth/accountService/linkCliHomeToAccountService')
  ).unlinkCliHomeFromAccountService(...args),
  createRelocationOperationId: () => `relocation-${randomUUID()}`,
  readRelocationSourceProfile: async (profileId) => {
    const { getActiveServerProfile, getServerProfile } = await import('@/server/serverProfiles');
    const profile = await (profileId ? getServerProfile(profileId) : getActiveServerProfile());
    if (!profile.homeConnectionDescriptor || profile.homeConnectionDescriptorAuthority !== 'exact') {
      throw Object.assign(new Error('The selected Home profile has no exact connection descriptor for relocation.'), { code: 'home_profile_unavailable' });
    }
    return { profileId: profile.id, name: profile.name, descriptor: profile.homeConnectionDescriptor };
  },
  publishRelocationDescriptor: async ({ profileId, descriptor }) => {
    const { adoptServerProfileHomeConnectionDescriptor } = await import('@/server/serverProfiles');
    const adopted = await adoptServerProfileHomeConnectionDescriptor({
      descriptor,
      expectedProfileId: profileId,
      observation: 'exact',
    });
    const retained = adopted.profile.homeConnectionDescriptor;
    if (!retained) throw new Error('Personal Home relocation descriptor was not retained.');
    return retained;
  },
  readRelocationDescriptor: async ({ profileId, homeServerIdentityId }) => {
    const { getServerProfile } = await import('@/server/serverProfiles');
    const profile = await getServerProfile(profileId);
    return profile.homeConnectionDescriptor?.homeServerIdentityId === homeServerIdentityId
      ? profile.homeConnectionDescriptor
      : null;
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parsePersonalHomeRelocationResult(value: unknown): PersonalHomeRelocationSourceResult | null {
  if (!isRecord(value)
    || typeof value.operationId !== 'string'
    || typeof value.destinationMachineId !== 'string'
    || !Number.isInteger(value.sourceDescriptorRevision)
    || (value.status !== 'committed' && value.status !== 'pending' && value.status !== 'returned')) {
    return null;
  }
  if (value.status === 'pending'
    && value.recoveryAction !== 'finish_move'
    && value.recoveryAction !== 'return_to_source') {
    return null;
  }
  return value as PersonalHomeRelocationSourceResult;
}

function takeFlag(args: string[], name: string): Readonly<{ present: boolean; rest: string[] }> {
  const rest = args.filter((value) => value !== name);
  return { present: rest.length !== args.length, rest };
}

function takeFlagValue(args: string[], name: string): Readonly<{ value: string | null; rest: string[] }> {
  const rest: string[] = [];
  let value: string | null = null;
  for (let index = 0; index < args.length; index += 1) {
    const current = String(args[index] ?? '');
    if (current === name) {
      const next = String(args[index + 1] ?? '');
      if (!next || next.startsWith('--')) throw new Error(`Missing value for ${name}.`);
      value = next;
      index += 1;
    } else if (current.startsWith(`${name}=`)) {
      value = current.slice(name.length + 1);
      if (!value) throw new Error(`Missing value for ${name}.`);
    } else {
      rest.push(current);
    }
  }
  return { value, rest };
}

function requirePath(value: string | undefined, label: string, deps: HomeCommandDeps): string {
  if (!value) throw new Error(`Missing ${label}.`);
  const resolved = deps.resolvePath(value);
  if (!resolved) throw new Error(`Invalid ${label}.`);
  return resolved;
}


function parseRuntimeChannel(value: string | null, defaultChannel: PublicReleaseRingLabel): PublicReleaseRingLabel {
  if (value === null) return defaultChannel;
  const channel = listPublicReleaseRingLabels().find(label => label === value);
  if (channel) return channel;
  throw Object.assign(new Error(`Unsupported Personal Home runtime channel: ${value}`), { code: 'invalid_runtime_target' });
}

function parseRuntimeMode(value: string | null): 'user' | 'system' {
  if (value === null) return 'user';
  if (value === 'user' || value === 'system') return value;
  throw Object.assign(new Error(`Unsupported Personal Home runtime mode: ${value}`), { code: 'invalid_runtime_target' });
}

function parseLinkAccountMode(value: string | null): 'auto' | 'never' {
  if (value === null || value === 'auto') return 'auto';
  if (value === 'never') return 'never';
  throw Object.assign(new Error(`Unsupported account linking mode: ${value}`), { code: 'invalid_params' });
}

function parseRelocationRecovery(value: unknown): PersonalHomeRelocationRecovery {
  if (!isRecord(value)) {
    throw Object.assign(new Error('Personal Home inspection returned invalid relocation recovery facts.'), { code: 'personal_home_inspection_incomplete' });
  }
  if (value.status === 'none') return { status: 'none' };
  if (value.status === 'ambiguous') return { status: 'ambiguous' };
  const operationId = typeof value.operationId === 'string' ? value.operationId.trim() : '';
  const destinationMachineId = typeof value.destinationMachineId === 'string' ? value.destinationMachineId.trim() : '';
  const sourceDescriptorRevision = value.sourceDescriptorRevision;
  if (value.status !== 'recovery_available'
    || !operationId
    || !destinationMachineId
    || typeof sourceDescriptorRevision !== 'number'
    || !Number.isSafeInteger(sourceDescriptorRevision)
    || sourceDescriptorRevision < 1
    || value.primaryAction !== 'finish_move'
    || (value.secondaryAction !== undefined && value.secondaryAction !== 'return_to_source')) {
    throw Object.assign(new Error('Personal Home inspection returned invalid relocation recovery facts.'), { code: 'personal_home_inspection_incomplete' });
  }
  return {
    status: 'recovery_available',
    operationId,
    destinationMachineId,
    sourceDescriptorRevision,
    primaryAction: 'finish_move',
    ...(value.secondaryAction === 'return_to_source' ? { secondaryAction: 'return_to_source' as const } : {}),
  };
}

function parseRelocationRecoveryAction(value: string | null): 'finish_move' | 'return_to_source' | null {
  if (value === null) return null;
  if (value === 'finish_move' || value === 'return_to_source') return value;
  throw Object.assign(new Error('--recovery-action must be finish_move or return_to_source.'), { code: 'invalid_params' });
}

async function resolvePostCreateHomeLink(params: Readonly<{
  mode: 'auto' | 'never';
  canAttempt: boolean;
  homeServerIdentityId: string;
  linkAccount?: HomeCommandDeps['linkAccount'];
  signal?: AbortSignal;
  expectedAccountServiceSelection?: CliAccountServiceSelectionAuthority;
}>): Promise<HomePostCreateLinkResult> {
  if (params.mode === 'never' || !params.canAttempt || !params.linkAccount) {
    return { kind: params.mode === 'never' ? 'not_requested' : 'unable_to_attempt' };
  }
  try {
    return await params.linkAccount({
      homeServerIdentityId: params.homeServerIdentityId,
      relink: false,
      signal: params.signal,
      ...(params.expectedAccountServiceSelection
        ? { expectedAccountServiceSelection: params.expectedAccountServiceSelection }
        : {}),
    });
  } catch {
    return { kind: 'failed' };
  }
}

/**
 * The sign-in-only command for the service this CLI already selected, or the
 * built-in default service `happier setup` would use when none is selected.
 */
async function signInCommand(selectedEndpoint: string | undefined): Promise<string> {
  const endpoint = selectedEndpoint ?? (await import('@/configuration')).configuration.buildDefaultProfile.accountService?.url ?? '<url>';
  return `${readCliToolName()} auth service use ${endpoint}`;
}

/** One human sentence per typed reason a link or unlink could not start. */
async function describeHomeLinkUnavailable(
  operation: 'link' | 'unlink',
  reason: CliHomeLinkUnavailableReason,
  selectedEndpoint?: string,
): Promise<string> {
  switch (reason) {
    case 'account_service_credentials_unavailable':
      return operation === 'link'
        ? `Sign in first with \`${await signInCommand(selectedEndpoint)}\`, then run this command again.`
        : `No sign-in service is selected on this computer. Sign in to the service this Home is linked to with \`${readCliToolName()} auth service use <address>\`, then run this command again.`;
    case 'home_profile_unavailable':
      return 'This computer has no verified connection to that Home. Connect to the Home first, then run this command again.';
    case 'home_credentials_unavailable':
      return 'This computer is not signed in to that Home. Sign in to the Home first, then run this command again.';
    case 'home_transport_unavailable':
      return 'The Home did not answer. Check that it is running and reachable, then run this command again.';
  }
}

async function printPersonalHomeCreateJson(result: PersonalHomeCreateResult): Promise<void> {
  const link = result.accountServiceLink;
  if (link.kind === 'failed' && link.refusal) {
    const { code, message, retryable } = link.refusal;
    await printJsonEnvelope({
      ok: true,
      kind: 'personal_home_create',
      data: { ...result, accountServiceLink: { kind: 'failed', refusal: { code, message, retryable } } },
    }, { exitCode: 0 });
    return;
  }
  await printJsonEnvelope({ ok: true, kind: 'personal_home_create', data: result }, { exitCode: 0 });
}

async function renderPostCreateHomeLink(
  result: HomePostCreateLinkResult,
  homeServerIdentityId: string,
  reentryCommand = `${readCliToolName()} home link-account --home ${homeServerIdentityId}`,
  knownAccountServiceEndpoint?: string,
): Promise<void> {
  if (result.kind === 'linked' || result.kind === 'not_requested') return;
  if (result.kind === 'unavailable' && result.reason === 'account_service_credentials_unavailable') {
    const endpoint = result.selectedEndpoint ?? knownAccountServiceEndpoint;
    console.log(`This Home is not linked to your account. Sign in first with \`${await signInCommand(endpoint)}\`, then run \`${readCliToolName()} home link-account --home ${homeServerIdentityId}\`.`);
    return;
  }
  if (result.kind === 'relink_required') {
    console.log(`This Home is linked using different trust facts. Review and rerun \`${readCliToolName()} home link-account --home ${homeServerIdentityId} --relink\`.`);
    return;
  }
  if (result.kind === 'failed' && result.refusal) {
    console.log(`The Home is ready, but account linking did not complete. ${result.refusal.message}`);
    return;
  }
  console.log(`The Home is ready, but account linking did not complete. Retry with \`${reentryCommand}\`.`);
}

async function runTask(params: Readonly<{
  runner: CliSystemTasksRunnerAdapter;
  spec: SystemTaskSpec;
  json: boolean;
  visible: boolean;
  signal?: AbortSignal;
  sleep: (ms: number) => Promise<void>;
  onPrompt?: (prompt: Readonly<{ kind: string; data: SystemTaskJsonObject }>, message: string) => Promise<unknown>;
  onEvent?: (event: SystemTaskEvent) => void;
  projectData?: (data: SystemTaskJsonValue) => SystemTaskJsonValue;
}>): Promise<SystemTaskJsonValue> {
  const rawResult = await runSystemTaskToCompletion({
    runner: params.runner,
    spec: params.spec,
    signal: params.signal,
    sleep: params.sleep,
    onPrompt: params.onPrompt,
    onEvent: params.visible || params.onEvent
      ? async (event: SystemTaskEvent) => {
          params.onEvent?.(event);
          if (!params.visible) return;
          if (params.json) await writeJsonStdout(event);
          else if (event.type !== 'prompt' && (event.message || event.stepId)) {
            console.log(event.message ?? HOME_MOVE_STEP_TEXT[event.stepId ?? ''] ?? event.stepId);
          }
        }
      : undefined,
  });
  const result = rawResult.ok && params.projectData
    ? { ...rawResult, data: params.projectData(rawResult.data ?? null) }
    : rawResult;
  if (params.visible && params.json) await writeJsonStdout({
    kind: 'personal_home_task_result',
    protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
    result,
  });
  if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code, personalHomeTaskFailure: true });
  return result.data ?? null;
}

/**
 * The manage-host task owns the host-neutral refusal sentence for its reconciliation codes. The
 * CLI host only appends the remedy it can actually offer: the explicit create flag (also the
 * way past a `--yes` decline).
 */
function withRemoteCreateCliRemedy(error: unknown): unknown {
  const code = isRecord(error) && typeof error.code === 'string' ? error.code : null;
  const flag = code === 'service_reconciliation_declined'
    ? '--replace-services'
    : code === 'release_channel_switch_declined'
      ? '--switch-channel'
      : null;
  if (!flag || !(error instanceof Error)) return error;
  return Object.assign(new Error(`${error.message} Or rerun with ${flag}.`), { code, personalHomeTaskFailure: true });
}

type PersonalHomePurposeReadParams = Readonly<{
  runner: CliSystemTasksRunnerAdapter;
  signal?: AbortSignal;
  sleep: (ms: number) => Promise<void>;
  runtime: Readonly<{
    channel: PublicReleaseRingLabel;
    mode: 'user' | 'system';
  }>;
}>;

async function readPersonalHomePurpose(params: PersonalHomePurposeReadParams): Promise<PersonalHomePurpose> {
  const purpose = await readPersonalHomePurposeIfInstalled(params);
  if (!purpose) throw noHomeOnThisComputer();
  return purpose;
}

function purposeNotPersonalHome(): Error {
  const cli = readCliToolName();
  return Object.assign(new Error([
    `The Home on this computer was set up with \`${cli} relay host install\`. This command works only for a Home made with \`${cli} home create\`.`,
    'To back it up or move it, stop it and copy its configuration and data: https://docs.happier.dev/self-hosting/self-host-runtime#moving-a-managed-home-to-another-computer',
  ].join('\n')), { code: 'purpose_not_personal_home' });
}

function noHomeOnThisComputer(): Error {
  return Object.assign(new Error(`There is no Home on this computer. Create one with \`${readCliToolName()} home create\`.`), { code: 'purpose_not_personal_home' });
}

/** Null when this computer has no Home runtime at all. */
async function readPersonalHomePurposeIfInstalled(params: PersonalHomePurposeReadParams): Promise<PersonalHomePurpose | null> {
  const data = await runTask({
    ...params,
    json: false,
    visible: false,
    spec: {
      protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
      kind: 'relay.runtime.status.v1',
      params: { target: { kind: 'local' }, ...params.runtime },
    },
  });
  if (isRecord(data) && data.installed === false && data.purpose === undefined) return null;
  if (!isRecord(data) || !isRecord(data.purpose) || data.purpose.kind !== 'personal-home') throw purposeNotPersonalHome();
  const canonicalServerUrl = typeof data.purpose.canonicalServerUrl === 'string'
    ? data.purpose.canonicalServerUrl.trim()
    : '';
  if (!canonicalServerUrl) throw Object.assign(new Error('Personal Home status did not provide its Home address.'), { code: 'personal_home_status_incomplete' });
  return { kind: 'personal-home', canonicalServerUrl };
}

function taskSpec(
  kind: string,
  purpose: PersonalHomePurpose | null,
  runtime: Readonly<{ channel: PublicReleaseRingLabel; mode: 'user' | 'system' }>,
  extra: Record<string, SystemTaskJsonValue> = {},
): SystemTaskSpec {
  return {
    protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
    kind,
    params: { target: { kind: 'local' }, ...runtime, ...(purpose ? { purpose } : {}), ...extra },
  };
}

type PersonalHomeOperationLabel = 'Backup' | 'Restore' | 'Erase';

function printSafeFacts(data: SystemTaskJsonValue, operation?: PersonalHomeOperationLabel, recoveryCommand?: string): void {
  if (!isRecord(data)) return;
  const output = createOutputBuilder();
  let factCount = 0;
  const add = (label: string, value: unknown): void => {
    if (typeof value === 'string' && value.trim()) {
      output.line(`${label}: ${value}`);
      factCount += 1;
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      output.line(`${label}: ${String(value)}`);
      factCount += 1;
    }
  };
  add('Path', data.path);
  add('SHA-256', data.sha256);
  if (operation === 'Backup' && typeof data.path === 'string' && data.path.trim()) {
    output.line('It contains readable conversations, Home data, the Home master secret, and trusted-device state.');
  }
  add('Outcome', data.outcome);
  add(operation ? `${operation} error` : 'Operation error', data.error);
  add('Home needs attention', data.homeNeedsAttention);
  if (isRecord(data.cleanupRequired)) {
    add('Cleanup required', data.cleanupRequired.kind);
    add('Cleanup path', data.cleanupRequired.path);
    add('Cleanup error', data.cleanupRequired.error);
  }
  add('Stopped running Home', data.stoppedRunningHome);
  add('Post-delete inspection complete', data.inspectionComplete);
  add('Post-delete inspection error', data.inspectionError);
  if (Array.isArray(data.removedPaths)) {
    for (const path of data.removedPaths) add('Removed', path);
  }
  if (Array.isArray(data.remainingOwnedPaths)) {
    for (const path of data.remainingOwnedPaths) add('Remaining owned', path);
  }
  if (Array.isArray(data.remainingUnknownPaths)) {
    for (const path of data.remainingUnknownPaths) add('Remaining unknown', path);
  }
  if (Array.isArray(data.rollbackPaths)) {
    for (const path of data.rollbackPaths) add('Rollback retained at', path);
  }
  add('Running', data.running);
  const recovery = recoveryCommand ? readRestoreRecoveryFacts(data) : null;
  const recoveryPending = Boolean(recovery?.status && recovery.status !== 'none');
  if (recovery?.status === 'rollback_available' && recovery.affectedTargets.length > 0) {
    output.line(recovery.phase === 'prepared'
      ? `A restore was interrupted before any Home data changed. Run \`${recoveryCommand}\` to clear the staged restore.`
      : `A previous restore was interrupted. Run \`${recoveryCommand}\` to roll it back.`);
  } else if (recovery?.status === 'finalization_available') {
    output.line(`The last restore completed and cleanup is pending. Run \`${recoveryCommand}\` to finish recovery.`);
  } else if (recoveryPending) {
    output.line('An interrupted restore needs manual repair. Keep the retained recovery files.');
  }
  if (recoveryPending) factCount += 1;
  add('Identity match', data.identityMatchesCurrentHome);
  add('Destination verified', data.destinationVerified);
  add('Source stopped', data.sourceStopped);
  if (isRecord(data.manifest)) {
    add('Home identity', data.manifest.homeServerIdentityId);
    add('Created', data.manifest.createdAt);
    add('Schema', data.manifest.schemaVersion);
    add('Archive format', data.manifest.format);
    add('Archive version', data.manifest.version);
  }
  if (isRecord(data.layout)) {
    add('Data directory', data.layout.dataDir);
    add('Database', data.layout.databasePath);
    add('Public files', data.layout.publicFilesDir);
    add('Private files', data.layout.privateFilesDir);
    add('Backups', data.layout.backupsDir);
  }
  if (isRecord(data.storage)) {
    add('Database bytes', data.storage.databaseBytes);
    if (typeof data.storage.backupsCount === 'number') {
      add('Backup archives', data.storage.backupsCountComplete === false
        ? `${String(data.storage.backupsCount)}+`
        : data.storage.backupsCount);
    }
    add('Estimated owned bytes', data.storage.estimatedOwnedBytes);
    if (!recoveryPending) {
      add('Erase preview complete', data.storage.estimatedOwnedBytesComplete);
      add('Erase preview reason', data.storage.estimatedOwnedBytesReason);
      if (Array.isArray(data.storage.ownedErasePaths)) {
        for (const path of data.storage.ownedErasePaths) add('Owned erase path', path);
      }
    }
  }
  if (factCount > 0) console.log(output.render());
}

async function confirmYesNo(params: Readonly<{
  message: string;
  deps: HomeCommandDeps;
  signal?: AbortSignal;
}>): Promise<boolean> {
  return await promptConfirmYesNo(params.message, {
    default: 'no',
    maxAttempts: 3,
    promptInputFn: params.deps.promptInput,
    ...(params.signal ? { signal: params.signal } : {}),
  });
}

function readRestoreRecoveryFacts(inspection: SystemTaskJsonValue): Readonly<{
  status: string;
  phase: string | null;
  affectedTargets: readonly string[];
}> {
  const recovery = isRecord(inspection) && isRecord(inspection.restoreRecovery)
    ? inspection.restoreRecovery
    : null;
  return {
    status: typeof recovery?.status === 'string' ? recovery.status : '',
    phase: typeof recovery?.phase === 'string' ? recovery.phase : null,
    affectedTargets: Array.isArray(recovery?.affectedTargets)
      ? recovery.affectedTargets.filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      : [],
  };
}

function reportLocalRestoreOutcome(operation: string, data: SystemTaskJsonValue, json: boolean): void {
  const failure = getRestoreOutcomeFailure(operation, data);
  if (!failure) return;
  // The task result already carries the outcome, including when another CLI invoked it over SSH.
  if (json) process.exitCode = 1;
  else throw failure;
}

function printOldComputerAdvice(json: boolean): void {
  if (!json) console.log("If this Home ran on another computer, stop Happier there: what is still saved there doesn't reach the restored Home.");
}

async function confirmDestructive(params: Readonly<{
  yes: boolean;
  interactive: boolean;
  prompt: string;
  nonInteractiveMessage: string;
  deps: HomeCommandDeps;
  signal?: AbortSignal;
}>): Promise<void> {
  if (params.yes) return;
  if (!params.interactive) throw Object.assign(new Error(params.nonInteractiveMessage), { code: 'confirmation_required' });
  const confirmed = await confirmYesNo({
    message: params.prompt,
    deps: params.deps,
    ...(params.signal ? { signal: params.signal } : {}),
  });
  if (!confirmed) throw Object.assign(new Error('Destructive operation was not confirmed; no mutation task was started.'), { code: 'confirmation_declined' });
}

export async function handleHomeCommand(
  argsRaw: string[],
  deps: HomeCommandDeps = DEFAULT_DEPS,
  signal?: AbortSignal,
  invocationHomeProfileId?: string,
): Promise<void> {
  const subcommand = argsRaw[0];
  if (!subcommand || subcommand === 'help' || subcommand === '--help' || subcommand === '-h') {
    const { showHomeHelp } = await import('./home/help');
    await showHomeHelp();
    return;
  }
  const jsonFlag = takeFlag(argsRaw.slice(1), '--json');
  const yesFlag = takeFlag(jsonFlag.rest, '--yes');
  const approvalStdinFlag = takeFlag(yesFlag.rest, '--approval-stdin');
  const channelFlag = takeFlagValue(approvalStdinFlag.rest, '--channel');
  const modeFlag = takeFlagValue(channelFlag.rest, '--mode');
  const linkAccountModeFlag = takeFlagValue(modeFlag.rest, '--link-account');
  const targetFlag = takeFlagValue(linkAccountModeFlag.rest, '--target');
  const recoveryActionFlag = takeFlagValue(targetFlag.rest, '--recovery-action');
  const sshFlag = takeFlagValue(recoveryActionFlag.rest, '--ssh');
  const trustedHostKeyFlag = takeFlagValue(sshFlag.rest, '--trusted-host-key');
  const backupFirstFlag = takeFlag(trustedHostKeyFlag.rest, '--backup-first');
  const backupOutputFlag = takeFlagValue(backupFirstFlag.rest, '--backup-output');
  const replaceServicesFlag = takeFlag(backupOutputFlag.rest, '--replace-services');
  const switchChannelFlag = takeFlag(replaceServicesFlag.rest, '--switch-channel');
  const defaultChannel = channelFlag.value !== null
    ? 'stable'
    : deps !== DEFAULT_DEPS
      ? deps.resolveDefaultChannel()
      : await (async () => {
          const { configuration } = await import('@/configuration');
          return configuration.publicReleaseRing === 'publicdev'
            ? 'dev'
            : configuration.publicReleaseRing;
        })();
  const runtime = {
    channel: parseRuntimeChannel(channelFlag.value, defaultChannel),
    mode: parseRuntimeMode(modeFlag.value),
  } as const;
  let args = switchChannelFlag.rest;
  const json = jsonFlag.present;
  const interactive = deps.isInteractiveTerminal() && !json;
  const promptUser = async (prompt: string): Promise<string> => signal
    ? await deps.promptInput(prompt, { signal })
    : await deps.promptInput(prompt);
  if (approvalStdinFlag.present && yesFlag.present) {
    throw Object.assign(new Error('Do not combine --approval-stdin with --yes.'), { code: 'invalid_params' });
  }
  if (targetFlag.value !== null && subcommand !== 'relocate') {
    throw Object.assign(new Error(`--target is supported only by \`${readCliToolName()} home relocate\`.`), { code: 'invalid_params' });
  }
  if (recoveryActionFlag.value !== null && subcommand !== 'relocate') {
    throw Object.assign(new Error(`--recovery-action is supported only by \`${readCliToolName()} home relocate\`.`), { code: 'invalid_params' });
  }
  /** The exact known_hosts line to accept without a prompt, for an unattended run
   * against a host whose key legitimately changed. */
  const trustedHostKey = trustedHostKeyFlag.value !== null
    ? (await import('./sshHostTrustPrompt')).normalizeTrustedHostKeyFlag(trustedHostKeyFlag.value)
    : undefined;
  if (trustedHostKey && !sshFlag.value && subcommand !== 'relocate') {
    throw Object.assign(
      new Error('--trusted-host-key applies to a Personal Home reached over SSH.'),
      { code: 'invalid_params' },
    );
  }
  const sshHostTrust: SystemTaskJsonObject = trustedHostKey ? { trustedHostKey } : {};
  if ((backupFirstFlag.present || backupOutputFlag.value !== null) && subcommand !== 'erase') {
    throw Object.assign(new Error(`--backup-first and --backup-output are supported only by \`${readCliToolName()} home erase\`.`), { code: 'invalid_params' });
  }
  if (backupOutputFlag.value !== null && !backupFirstFlag.present) {
    throw Object.assign(new Error('--backup-output requires --backup-first.'), { code: 'invalid_params' });
  }
  if (backupFirstFlag.present && approvalStdinFlag.present) {
    throw Object.assign(
      new Error('--backup-first is not available under --approval-stdin; the invoking client owns the pre-erase backup offer.'),
      { code: 'invalid_params' },
    );
  }
  if ((replaceServicesFlag.present || switchChannelFlag.present) && subcommand !== 'create') {
    throw Object.assign(
      new Error(`--replace-services and --switch-channel are supported only by \`${readCliToolName()} home create\`.`),
      { code: 'invalid_params' },
    );
  }
  /** Resolves the plan-required pre-erase verified-backup offer into an explicit
   * destination outside the erased data, or `null` when no backup was chosen. */
  const resolvePreEraseBackupOutputPath = async (): Promise<string | null> => {
    const chosen = backupFirstFlag.present
      || (interactive && !yesFlag.present && !approvalStdinFlag.present
        && await confirmYesNo({
          message: 'Create and verify a Personal Home backup before erasing data?',
          deps,
          ...(signal ? { signal } : {}),
        }));
    if (!chosen) return null;
    const requested = backupOutputFlag.value
      ?? (interactive ? (await promptUser('Destination for the verified pre-erase backup: ')).trim() : '');
    if (!requested) {
      throw Object.assign(
        new Error('A pre-erase verified backup requires --backup-output PATH outside the Personal Home data roots.'),
        { code: 'backup_output_required' },
      );
    }
    return requirePath(requested, 'pre-erase backup output path', deps);
  };
  /** Verified pre-erase backup target, rebound against the erase confirmation facts. */
  let preEraseVerifiedIdentity: string | null = null;
  let verifiedLocalPreEraseBackupPath: string | null = null;
  let remotePreEraseTarget: Readonly<{
    sshHost: string;
    canonicalServerUrl: string;
    homeServerIdentityId: string;
    paths: readonly string[];
  }> | null = null;
  let eraseTargetDriftedAfterBackup = false;
  const readVerifiedPreEraseBackupIdentity = async (
    backup: SystemTaskJsonValue,
    verification: SystemTaskJsonValue,
    requestedOutputPath: string,
  ): Promise<string> => {
    const cleanupRequired = isRecord(backup) && isRecord(backup.cleanupRequired)
      ? backup.cleanupRequired
      : null;
    if (cleanupRequired?.kind === 'backup_staging'
      && typeof cleanupRequired.path === 'string'
      && cleanupRequired.path.trim()) {
      throw Object.assign(
        new Error(`The verified backup is safe, but its protected staging copy still exists at ${cleanupRequired.path.trim()}. Remove that exact path before erasing the Home.`),
        {
          code: 'personal_home_backup_cleanup_required',
          cleanupPath: cleanupRequired.path.trim(),
          personalHomeTaskFailure: true,
        },
      );
    }
    const backupPath = isRecord(backup) && typeof backup.path === 'string' ? backup.path.trim() : '';
    const backupIdentity = isRecord(backup) && isRecord(backup.manifest) && typeof backup.manifest.homeServerIdentityId === 'string'
      ? backup.manifest.homeServerIdentityId.trim()
      : '';
    const { isHappierRuntimePathWithinRoot } = await import('@happier-dev/cli-common/happierRuntime');
    if (!backupPath
      || !backupIdentity
      || !isRecord(backup)
      || typeof backup.sha256 !== 'string'
      || !isHappierRuntimePathWithinRoot(backupPath, requestedOutputPath)
      || !isHappierRuntimePathWithinRoot(requestedOutputPath, backupPath)) {
      throw Object.assign(
        new Error('The pre-erase backup did not return verified final facts at the requested destination; erase was not started.'),
        { code: 'invalid_backup_result' },
      );
    }
    if (!isRecord(verification) || !isRecord(verification.manifest)) {
      throw Object.assign(
        new Error('The pre-erase backup did not return a valid manifest; erase was not started.'),
        { code: 'invalid_backup_manifest' },
      );
    }
    if (verification.manifest.format !== 'happier-personal-home-backup' || verification.manifest.version !== 1) {
      throw Object.assign(
        new Error('The pre-erase backup schema is unsupported; erase was not started.'),
        { code: 'unsupported_backup_schema' },
      );
    }
    if (verification.identityMatchesCurrentHome !== 'match'
      || verification.manifest.homeServerIdentityId !== backupIdentity) {
      throw Object.assign(
        new Error('The pre-erase backup does not verify against this Personal Home; erase was not started.'),
        { code: 'identity_mismatch' },
      );
    }
    return backupIdentity;
  };
  const failOnEraseTargetDrift = (error: unknown): never => {
    if (!eraseTargetDriftedAfterBackup) throw error;
    throw Object.assign(
      new Error('The Personal Home changed after the verified backup; nothing was erased.'),
      { code: 'identity_mismatch' },
    );
  };
  if (subcommand === 'create') {
    const aliasFlag = takeFlag(args, '--this-computer');
    args = aliasFlag.rest;
    if (args.length > 0) throw new Error(`Unknown home create arguments: ${args.join(' ')}`);
    if (aliasFlag.present && sshFlag.value) {
      throw Object.assign(new Error('Do not combine --this-computer with --ssh.'), { code: 'invalid_params' });
    }
    const linkAccountMode = parseLinkAccountMode(linkAccountModeFlag.value);
    const { readRelayRuntimeTaskChannel } = await import('@happier-dev/cli-common/systemTasks');
    const createTarget: PersonalHomeRuntimeTarget = {
      channel: readRelayRuntimeTaskChannel(runtime.channel) || 'stable',
      mode: runtime.mode,
    };
    const selectedAccountService = !json && linkAccountMode === 'auto'
        ? await deps.resolveSelectedAccountServicePresentation?.({ signal, timeoutMs: 6_000 })
        : null;
    const expectedAccountServiceSelection = selectedAccountService?.selection;
    const serviceDisplayName = selectedAccountService?.displayName;
    const displayedServiceEndpoint = serviceDisplayName ? expectedAccountServiceSelection?.endpoint : undefined;
    if (!json) {
      const place = sshFlag.value ?? 'this computer';
      console.log([
        `Creating a Personal Home on ${place} (${createTarget.mode} mode, ${createTarget.channel} channel).`,
        `What it stores isn't end-to-end encrypted and is readable on ${place}.`,
        linkAccountMode === 'never'
          ? 'Your other devices will not find it by themselves.'
          : serviceDisplayName
            ? `Your other devices find it through ${serviceDisplayName} (${displayedServiceEndpoint}).`
            : 'Your other devices find it once your sign-in service answers.',
        'This installs or reuses the managed server, creates its first account, closes signup, and sets up the background service.',
      ].join('\n'));
    }
    if (sshFlag.value) {
      const remoteData = await runTask({
        runner: deps.createRunner(createTarget),
        spec: {
          protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
          kind: 'remote.ssh.manageHost.v1',
          params: {
            action: 'personalHome.create',
            channel: createTarget.channel,
            relayRuntime: createTarget,
            pairDevice: interactive,
            // The creator always needs a Home credential. --link-account only
            // controls the separate Account Service publication performed after
            // creation succeeds.
            enrollInvokingClient: true,
            ...(replaceServicesFlag.present ? { replaceServices: true } : {}),
            ...(switchChannelFlag.present ? { switchChannel: true } : {}),
            ssh: { target: sshFlag.value, auth: 'agent', ...sshHostTrust },
          },
        },
        json,
        visible: !json,
        signal,
        sleep: deps.sleep,
        onPrompt: async (prompt, message) => {
          const {
            answerRemoteBackgroundServiceReplacementPrompt,
            answerSshHostTrustPrompt,
            isSshHostTrustPromptKind,
          } = await import('./sshHostTrustPrompt');
          if (prompt.kind === 'daemon.replaceRemoteBackgroundServices') {
            if (!yesFlag.present && !interactive) {
              throw Object.assign(
                new Error('Remote background-service replacement requires an interactive terminal or explicit --replace-services.'),
                { code: 'prompt_required' },
              );
            }
            // `home create --yes` never grants replacement: --replace-services does.
            return await answerRemoteBackgroundServiceReplacementPrompt({
              data: prompt.data,
              assumeYes: yesFlag.present,
              assumeYesMeans: 'decline',
              interactive,
              message,
              confirm: async (promptMessage) => await confirmYesNo({
                message: promptMessage,
                deps,
                ...(signal ? { signal } : {}),
              }),
            });
          }
          if (prompt.kind === 'releaseChannel.switchDefaultForSetup') {
            if (yesFlag.present) return { switchDefaultReleaseChannel: false };
            if (!interactive) {
              throw Object.assign(
                new Error('Changing the remote default release channel requires an interactive terminal or explicit --switch-channel.'),
                { code: 'prompt_required' },
              );
            }
            return {
              switchDefaultReleaseChannel: await confirmYesNo({
                message: message || `Switch the remote default release channel to ${createTarget.channel}?`,
                deps,
                ...(signal ? { signal } : {}),
              }),
            };
          }
          if (!isSshHostTrustPromptKind(prompt.kind)) {
            throw Object.assign(new Error(`Remote Personal Home creation requires unsupported input: ${prompt.kind}`), { code: 'prompt_required' });
          }
          return await answerSshHostTrustPrompt({
            prompt: { kind: prompt.kind, data: prompt.data },
            assumeYes: yesFlag.present,
            interactive,
            message,
            confirm: async (promptMessage) => await confirmYesNo({
              message: `${promptMessage}\nTrust this host key?`,
              deps,
              ...(signal ? { signal } : {}),
            }),
          });
        },
      }).catch((error: unknown) => {
        throw withRemoteCreateCliRemedy(error);
      });
      const created = await parseRemotePersonalHomeCreateTaskData(remoteData);
      const { pairing, invokingClientEnrollment, ...createdFacts } = created;
      const accountServiceLink = await resolvePostCreateHomeLink({
        mode: linkAccountMode,
        canAttempt: invokingClientEnrollment.kind === 'enrolled',
        homeServerIdentityId: created.homeServerIdentityId,
        linkAccount: deps.linkAccount,
        signal,
        ...(expectedAccountServiceSelection ? { expectedAccountServiceSelection } : {}),
      });
      const result: PersonalHomeCreateResult = {
        ...createdFacts,
        ...createTarget,
        accountServiceLink,
        invokingClientEnrollment,
        ...(pairing.kind === 'not_requested' ? {} : { pairing }),
      };
      if (json) {
        await printPersonalHomeCreateJson(result);
      } else {
        console.log(`Remote Personal Home ready at ${created.canonicalServerUrl}`);
        const pairingReentry = invokingClientEnrollment.kind === 'enrolled'
          ? `${readCliToolName()} home pair-device --home ${created.homeServerIdentityId}`
          : `${readCliToolName()} home create --ssh ${sshFlag.value} --link-account ${linkAccountMode}`;
        if (pairing.kind === 'carrier_failed' || pairing.kind === 'features_failed') {
          const { describeCliHomeQrAcquisitionFailure } = await import('@/auth/directHomeQr/runCliDirectHomeQr');
          console.log(describeCliHomeQrAcquisitionFailure(pairing));
          console.log(`Retry pairing with \`${pairingReentry}\`.`);
        } else if (pairing.kind === 'cancelled' || pairing.kind === 'expired') {
          console.log(`Device pairing did not complete. Retry with \`${pairingReentry}\`.`);
        } else if (pairing.kind !== 'completed' && pairing.kind !== 'not_requested') {
          console.log(`The Home was created, but device pairing is incomplete. Retry with \`${pairingReentry}\`.`);
        }
        if (linkAccountMode === 'auto') {
          await renderPostCreateHomeLink(
            accountServiceLink,
            created.homeServerIdentityId,
            invokingClientEnrollment.kind === 'enrolled'
              ? undefined
              : `${readCliToolName()} home create --ssh ${sshFlag.value} --link-account auto`,
            displayedServiceEndpoint,
          );
        }
      }
      return;
    }
    if (!deps.createPersonalHome || !deps.reconcileCreatedHome) {
      throw Object.assign(new Error('Local Personal Home creation is unavailable in this build.'), { code: 'personal_home_create_unavailable' });
    }
    let onEvent: PersonalHomeCreateProgressReporter | undefined;
    if (json && yesFlag.present && linkAccountMode === 'never') {
      const { buildPersonalHomeCreateProgressEvent, PERSONAL_HOME_CREATE_SYSTEM_TASK_STREAM_ENV } =
        await import('@happier-dev/cli-common/systemTasks');
      if (process.env[PERSONAL_HOME_CREATE_SYSTEM_TASK_STREAM_ENV] === '1') {
        onEvent = event => {
          const progress = buildPersonalHomeCreateProgressEvent(event);
          // Keep the command's result authoritative if its progress receiver goes away.
          if (progress) void writeJsonStdout(progress).catch(() => undefined);
        };
      }
    }
    const created = await deps.createPersonalHome(createTarget, {
      allowErasedRuntimeRecreate: true,
      signal,
      ...(onEvent ? { onEvent } : {}),
    });
    await deps.reconcileCreatedHome(created.profileId, {
      quiet: json,
      signal,
      ...(onEvent ? { onEvent } : {}),
      ...(replaceServicesFlag.present ? { replaceServices: true } : {}),
      ...(switchChannelFlag.present ? { switchChannel: true } : {}),
    });
    if (interactive && deps.pairDevice) {
      const paired = await deps.pairDevice({ profileRef: created.profileId, copyLink: false, signal });
      if (paired.kind === 'update_required') {
        console.log(`This Home requires an update before another device can be paired. Retry with \`${readCliToolName()} home pair-device\`.`);
      } else if (paired.kind === 'carrier_failed' || paired.kind === 'features_failed') {
        const { describeCliHomeQrAcquisitionFailure } = await import('@/auth/directHomeQr/runCliDirectHomeQr');
        console.log(describeCliHomeQrAcquisitionFailure(paired));
        console.log(`Retry with \`${readCliToolName()} home pair-device\`.`);
      } else if (paired.kind !== 'completed' && paired.kind !== 'cancelled' && paired.kind !== 'expired') {
        console.log(`Device pairing did not complete. Retry with \`${readCliToolName()} home pair-device\`.`);
      }
    }
    const accountServiceLink = await resolvePostCreateHomeLink({
      mode: linkAccountMode,
      canAttempt: true,
      homeServerIdentityId: created.homeServerIdentityId,
      linkAccount: deps.linkAccount,
      signal,
      ...(expectedAccountServiceSelection ? { expectedAccountServiceSelection } : {}),
    });
    const result: PersonalHomeCreateResult = {
      status: 'complete',
      profileId: created.profileId,
      homeServerIdentityId: created.homeServerIdentityId,
      canonicalServerUrl: created.canonicalServerUrl,
      accountCreated: created.accountCreated,
      ...createTarget,
      ...(created.descriptor ? { descriptor: created.descriptor } : {}),
      accountServiceLink,
    };
    if (json) {
      await printPersonalHomeCreateJson(result);
    } else {
      console.log(`Personal Home ready at ${created.canonicalServerUrl}`);
      await renderPostCreateHomeLink(accountServiceLink, created.homeServerIdentityId, undefined, displayedServiceEndpoint);
    }
    return;
  }
  if (approvalStdinFlag.present && subcommand !== 'restore' && subcommand !== 'recover-restore' && subcommand !== 'erase') {
    throw Object.assign(new Error('--approval-stdin is reserved for remote destructive Home execution.'), { code: 'invalid_params' });
  }
  if (linkAccountModeFlag.value !== null) {
    throw Object.assign(new Error(`--link-account is supported only by \`${readCliToolName()} home create\`.`), { code: 'invalid_params' });
  }
  if (subcommand === 'pair-device') {
    if (sshFlag.value) throw Object.assign(new Error('--ssh is not supported by home pair-device.'), { code: 'invalid_params' });
    const homeFlag = takeFlagValue(args, '--home');
    const homeProfileId = homeFlag.value ?? invocationHomeProfileId;
    const copyLinkFlag = takeFlag(homeFlag.rest, '--copy-link');
    const taskStreamFlag = takeFlag(copyLinkFlag.rest, '--system-task-stream');
    if (taskStreamFlag.rest.length > 0) throw new Error(`Unknown home pair-device arguments: ${taskStreamFlag.rest.join(' ')}`);
    if (taskStreamFlag.present) {
      if (json || copyLinkFlag.present) {
        throw Object.assign(new Error('System-task pairing stream cannot be combined with public output flags.'), { code: 'invalid_params' });
      }
      if (!deps.pairDevice) throw Object.assign(new Error('Direct Home device pairing is unavailable in this build.'), { code: 'pair_device_unavailable' });
      const { encodeCliDirectHomeQrTaskStreamEvent } = await import('@/auth/directHomeQr/runCliDirectHomeQr');
      const outcome = await deps.pairDevice({
        ...(homeProfileId ? { profileRef: homeProfileId } : {}),
        copyLink: false,
        signal,
        onInvite: ({ link }) => console.log(encodeCliDirectHomeQrTaskStreamEvent({ v: 1, kind: 'home_pair_device.invite', link })),
      });
      console.log(encodeCliDirectHomeQrTaskStreamEvent({ v: 1, kind: 'home_pair_device.result', result: outcome }));
      return;
    }
    if (json) throw Object.assign(new Error('Device pairing QR and enrollment links are not available in JSON output.'), { code: 'interactive_required' });
    if (!deps.pairDevice) throw Object.assign(new Error('Direct Home device pairing is unavailable in this build.'), { code: 'pair_device_unavailable' });
    if (!deps.isInteractiveTerminal() && !copyLinkFlag.present) {
      throw Object.assign(new Error('A terminal is required to render the QR code; use --copy-link for the explicit link-only flow.'), { code: 'interactive_required' });
    }
    const outcome = await deps.pairDevice({
      ...(homeProfileId ? { profileRef: homeProfileId } : {}),
      copyLink: copyLinkFlag.present,
      signal,
    });
    if (outcome.kind === 'completed') {
      console.log(`Device paired${outcome.requestedDeviceLabel ? `: ${outcome.requestedDeviceLabel}` : '.'}`);
      return;
    }
    if (outcome.kind === 'cancelled') throw Object.assign(new Error('Device pairing was cancelled.'), { code: 'cancelled' });
    if (outcome.kind === 'expired') throw Object.assign(new Error(`The pairing session expired. Run \`${readCliToolName()} home pair-device\` to start a new session.`), { code: 'pairing_expired' });
    if (outcome.kind === 'update_required') throw Object.assign(new Error('This Home does not advertise the required bound-qr-v2 capability. Update the Home and retry.'), { code: 'update_required' });
    if (outcome.kind === 'invalid_request') throw Object.assign(new Error('The joining device request did not match this Home QR session.'), { code: 'invalid_pairing_request' });
    if (outcome.kind === 're_link_required') {
      const { CLI_HOME_QR_RELINK_REQUIRED_MESSAGE } = await import('@/auth/directHomeQr/runCliDirectHomeQr');
      throw Object.assign(new Error(CLI_HOME_QR_RELINK_REQUIRED_MESSAGE), { code: outcome.kind });
    }
    if (outcome.kind === 'carrier_failed' || outcome.kind === 'features_failed') {
      const { describeCliHomeQrAcquisitionFailure } = await import('@/auth/directHomeQr/runCliDirectHomeQr');
      throw Object.assign(new Error(describeCliHomeQrAcquisitionFailure(outcome), { cause: outcome }), { code: 'pairing_failed' });
    }
    if (outcome.kind === 'failed') {
      const message = outcome.status === 401
        ? await describeHomeLinkUnavailable('link', 'home_credentials_unavailable')
        : outcome.status === 412
          ? await describeHomeLinkUnavailable('link', 'home_profile_unavailable')
          : `Device pairing failed (${outcome.status}).`;
      throw Object.assign(new Error(message), { code: 'pairing_failed' });
    }
    throw Object.assign(new Error('Device pairing did not reach a terminal state.'), { code: 'pairing_failed' });
  }
  if (subcommand === 'link-account') {
    if (sshFlag.value) throw Object.assign(new Error('--ssh is not supported by home link-account.'), { code: 'invalid_params' });
    const homeFlag = takeFlagValue(args, '--home');
    const homeProfileId = homeFlag.value ?? invocationHomeProfileId;
    const relinkFlag = takeFlag(homeFlag.rest, '--relink');
    if (relinkFlag.rest.length > 0) throw new Error(`Unknown home link-account arguments: ${relinkFlag.rest.join(' ')}`);
    if (!deps.linkAccount) throw Object.assign(new Error('Account-based Home linking is unavailable in this build.'), { code: 'link_account_unavailable' });
    const outcome = await deps.linkAccount({
      ...(homeProfileId ? { homeServerIdentityId: homeProfileId } : {}),
      relink: relinkFlag.present,
      signal,
    });
    if (outcome.kind === 'linked') {
      console.log('This Home is now available on your other devices.');
      return;
    }
    if (outcome.kind === 'relink_required' && !relinkFlag.present) {
      throw Object.assign(new Error('This Home is already linked using different trust facts. Rerun with --relink only after reviewing that replacement.'), { code: 'relink_required' });
    }
    if (outcome.kind === 'unavailable') {
      throw Object.assign(
        new Error(await describeHomeLinkUnavailable('link', outcome.reason, outcome.selectedEndpoint)),
        { code: outcome.reason },
      );
    }
    if (outcome.kind === 'cancelled') throw Object.assign(new Error('Home linking was cancelled.'), { code: 'cancelled' });
    if (outcome.kind === 'relink_required') throw Object.assign(new Error('Account relinking was not accepted.'), { code: 'relink_required' });
    if (outcome.refusal) throw outcome.refusal;
    throw Object.assign(new Error('Account-based Home linking failed.'), { code: 'link_account_failed' });
  }
  if (subcommand === 'unlink-account') {
    if (sshFlag.value) throw Object.assign(new Error('--ssh is not supported by home unlink-account.'), { code: 'invalid_params' });
    const homeFlag = takeFlagValue(args, '--home');
    const homeProfileId = homeFlag.value ?? invocationHomeProfileId;
    if (homeFlag.rest.length > 0) throw new Error(`Unknown home unlink-account arguments: ${homeFlag.rest.join(' ')}`);
    if (!deps.unlinkAccount) throw Object.assign(new Error('Account-based Home unlinking is unavailable in this build.'), { code: 'unlink_account_unavailable' });
    const outcome = await deps.unlinkAccount({
      ...(homeProfileId ? { homeServerIdentityId: homeProfileId } : {}),
      signal,
    });
    if (outcome.kind === 'unlinked') {
      // Truthful about the exact boundary: the refusal is forward-looking, and
      // sessions the service already obtained are the Home's to revoke.
      console.log('Stopped future account-based sign-in for this Home.');
      console.log('Devices already signed in keep their access until signed out on the Home.');
      return;
    }
    if (outcome.kind === 'unavailable') throw Object.assign(new Error(await describeHomeLinkUnavailable('unlink', outcome.reason)), { code: outcome.reason });
    if (outcome.kind === 'cancelled') throw Object.assign(new Error('Home unlinking was cancelled.'), { code: 'cancelled' });
    throw Object.assign(new Error('Account-based Home unlinking failed.'), { code: 'unlink_account_failed' });
  }
  if (subcommand === 'relocate') {
    if (sshFlag.value) throw Object.assign(new Error('Use --target, not --ssh, to select the relocation destination.'), { code: 'invalid_params' });
    const target = targetFlag.value?.trim() ?? '';
    if (!target || args.length > 0) {
      throw Object.assign(new Error('Usage: happier home relocate --target user@host [--recovery-action finish_move|return_to_source] [--yes]'), { code: 'invalid_params' });
    }
    if (!deps.readRelocationSourceProfile || !deps.publishRelocationDescriptor || !deps.readRelocationDescriptor) {
      throw Object.assign(new Error('Personal Home relocation profile publication is unavailable in this build.'), { code: 'relocation_unavailable' });
    }
    const [{ PERSONAL_HOME_SYSTEM_TASK_KINDS }, { HomeConnectionDescriptorV1Schema }] = await Promise.all([
      import('@happier-dev/cli-common/systemTasks'),
      import('@happier-dev/protocol/auth/accountDirectory'),
    ]);
    const runner = deps.createRunner(runtime);
    const purpose = await readPersonalHomePurpose({ runner, signal, sleep: deps.sleep, runtime });
    const inspection = await runTask({
      runner,
      spec: taskSpec(PERSONAL_HOME_SYSTEM_TASK_KINDS.inspect, purpose, runtime),
      json: false,
      visible: false,
      signal,
      sleep: deps.sleep,
    });
    const inspectionRecord = isRecord(inspection) ? inspection : null;
    const recovery = parseRelocationRecovery(inspectionRecord?.relocationRecovery);
    if (recovery.status === 'ambiguous') {
      throw Object.assign(new Error('Personal Home relocation recovery state is ambiguous; repair is required before another move.'), { code: 'relocation_recovery_ambiguous' });
    }
    const source = await deps.readRelocationSourceProfile(invocationHomeProfileId);
    const sourceDescriptor = HomeConnectionDescriptorV1Schema.parse(source.descriptor);
    const inspectedHomeServerIdentityId = isRecord(inspectionRecord?.identity)
      && typeof inspectionRecord.identity.homeServerIdentityId === 'string'
      ? inspectionRecord.identity.homeServerIdentityId.trim()
      : '';
    if (!inspectedHomeServerIdentityId) {
      throw Object.assign(new Error('Personal Home inspection did not return the managed Home identity.'), { code: 'personal_home_inspection_incomplete' });
    }
    if (inspectedHomeServerIdentityId !== sourceDescriptor.homeServerIdentityId) {
      throw Object.assign(new Error('The selected Home profile does not match this computer\'s managed Personal Home.'), { code: 'home_profile_mismatch' });
    }
    if (recovery.status === 'none' && sourceDescriptor.canonicalServerUrl !== purpose.canonicalServerUrl) {
      throw Object.assign(new Error('The selected Home profile does not match this computer\'s managed Personal Home.'), { code: 'home_profile_mismatch' });
    }
    const requestedRecoveryAction = parseRelocationRecoveryAction(recoveryActionFlag.value);
    let recoveryAction: 'finish_move' | 'return_to_source' | undefined;
    let operationId: string;
    let sourceDescriptorRevision: number;
    if (recovery.status === 'recovery_available') {
      if (target !== recovery.destinationMachineId) {
        throw Object.assign(new Error(`The interrupted relocation is reserved for SSH destination ${recovery.destinationMachineId}; refuse to resume it through ${target}.`), { code: 'relocation_destination_mismatch' });
      }
      if (requestedRecoveryAction === 'return_to_source' && recovery.secondaryAction !== 'return_to_source') {
        throw Object.assign(new Error('Return to the original Home is no longer safe because destination publication has advanced.'), { code: 'relocation_recovery_action_unavailable' });
      }
      if (requestedRecoveryAction) {
        recoveryAction = requestedRecoveryAction;
      } else {
        if (!interactive) {
          throw Object.assign(new Error('Interrupted relocation recovery requires --recovery-action finish_move or return_to_source.'), { code: 'relocation_recovery_action_required' });
        }
        const available = recovery.secondaryAction === 'return_to_source'
          ? 'finish_move or return_to_source'
          : 'finish_move';
        const selected = (await promptUser(`Interrupted relocation found. Choose ${available}: `)).trim();
        const selectedAction = parseRelocationRecoveryAction(selected);
        if (!selectedAction) {
          throw Object.assign(new Error('A relocation recovery action is required.'), { code: 'relocation_recovery_action_required' });
        }
        recoveryAction = selectedAction;
        if (recoveryAction === 'return_to_source' && recovery.secondaryAction !== 'return_to_source') {
          throw Object.assign(new Error('Return to the original Home is no longer safe because destination publication has advanced.'), { code: 'relocation_recovery_action_unavailable' });
        }
      }
      operationId = recovery.operationId;
      sourceDescriptorRevision = recovery.sourceDescriptorRevision;
    } else {
      if (requestedRecoveryAction) {
        throw Object.assign(new Error('No interrupted Personal Home relocation is available for recovery.'), { code: 'relocation_recovery_unavailable' });
      }
      await confirmDestructive({
        yes: yesFlag.present,
        interactive,
        prompt: [
          `Move ${source.name || 'this Personal Home'} to SSH destination ${target}?`,
          `Home: ${sourceDescriptor.canonicalServerUrl}`,
          `Home identity: ${sourceDescriptor.homeServerIdentityId}`,
          'The source will stop before the final backup and remain quarantined after publication.',
        ].join('\n'),
        nonInteractiveMessage: 'Personal Home relocation requires an interactive terminal or explicit --yes.',
        deps,
        ...(signal ? { signal } : {}),
      });
      operationId = (deps.createRelocationOperationId ?? (() => `relocation-${randomUUID()}`))();
      sourceDescriptorRevision = sourceDescriptor.revision;
    }
    const relocationData = await runTask({
      runner,
      spec: {
        protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
        kind: 'remote.ssh.manageHost.v1',
        params: {
          action: 'personalHome.relocate',
          channel: runtime.channel,
          relayRuntime: runtime,
          personalHomeRelocation: {
            operationId,
            destinationMachineId: target,
            sourceDescriptorRevision,
            ...(recoveryAction ? { recoveryAction } : {}),
          },
          ssh: { target, auth: 'agent', ...sshHostTrust },
        },
      },
      json,
      visible: !json,
      signal,
      sleep: deps.sleep,
      onPrompt: async (prompt, message) => {
        const { answerSshHostTrustPrompt, isSshHostTrustPromptKind } = await import('./sshHostTrustPrompt');
        if (isSshHostTrustPromptKind(prompt.kind)) {
          return await answerSshHostTrustPrompt({
            prompt: { kind: prompt.kind, data: prompt.data },
            assumeYes: yesFlag.present,
            interactive,
            message,
            confirm: async (promptMessage) => await confirmYesNo({
              message: `${promptMessage}\nTrust this host key?`,
              deps,
              ...(signal ? { signal } : {}),
            }),
          });
        }
        if (prompt.data.operationId !== operationId || prompt.data.homeServerIdentityId !== sourceDescriptor.homeServerIdentityId) {
          throw Object.assign(new Error('Personal Home relocation prompt did not match the requested operation.'), { code: 'prompt_mismatch' });
        }
        if (prompt.kind === 'personal_home.publish_relocation_descriptor.v1') {
          const descriptor = HomeConnectionDescriptorV1Schema.parse(prompt.data.connectionDescriptor);
          if (descriptor.homeServerIdentityId !== sourceDescriptor.homeServerIdentityId) {
            throw Object.assign(new Error('Personal Home relocation publication targeted another Home.'), { code: 'home_identity_mismatch' });
          }
          const published = HomeConnectionDescriptorV1Schema.parse(
            await deps.publishRelocationDescriptor!({ profileId: source.profileId, descriptor }),
          );
          if (published.homeServerIdentityId !== sourceDescriptor.homeServerIdentityId) {
            throw Object.assign(new Error('Personal Home relocation publication returned another Home.'), { code: 'home_identity_mismatch' });
          }
          return { descriptor: published };
        }
        if (prompt.kind === 'personal_home.read_relocation_descriptor.v1') {
          const currentRaw = await deps.readRelocationDescriptor!({
            profileId: source.profileId,
            homeServerIdentityId: sourceDescriptor.homeServerIdentityId,
          });
          const current = currentRaw === null ? null : HomeConnectionDescriptorV1Schema.parse(currentRaw);
          if (current && current.homeServerIdentityId !== sourceDescriptor.homeServerIdentityId) {
            throw Object.assign(new Error('Personal Home relocation readback returned another Home.'), { code: 'home_identity_mismatch' });
          }
          return { descriptor: current };
        }
        throw Object.assign(new Error(`Personal Home relocation requires unsupported input: ${prompt.kind}`), { code: 'prompt_required' });
      },
    });
    const relocationResult = isRecord(relocationData) && relocationData.action === 'personalHome.relocate'
      ? parsePersonalHomeRelocationResult(relocationData.personalHome)
      : null;
    if (!relocationResult) {
      throw Object.assign(new Error('Personal Home relocation returned an invalid result.'), { code: 'invalid_cli_response' });
    }
    if (relocationResult.status === 'pending') {
      const recoveryCommand = `${readCliToolName()} home relocate --target ${target} --recovery-action ${relocationResult.recoveryAction}`;
      throw Object.assign(
        new Error(`Personal Home relocation is pending; both Homes remain stopped. Continue with \`${recoveryCommand}\`.`),
        {
          code: 'personal_home_relocation_incomplete',
          personalHomeTaskFailure: true,
          status: relocationResult.status,
          recoveryAction: relocationResult.recoveryAction,
        },
      );
    }
    if (json) {
      await printJsonEnvelope({ ok: true, kind: 'personal_home_relocation', data: relocationResult }, { exitCode: 0 });
    } else {
      console.log(`Personal Home relocation ${relocationResult.status}.`);
      if (relocationResult.destinationCleanupNeedsAttention === true) {
        console.log(`Destination cleanup needs attention. Retry with \`${readCliToolName()} home relocate --target ${target} --recovery-action finish_move\`.`);
      }
    }
    return;
  }
  if (sshFlag.value) {
    const actionByCommand = {
      status: 'personalHome.status',
      backup: 'personalHome.backup',
      'verify-backup': 'personalHome.verifyBackup',
      restore: 'personalHome.restore',
      'recover-restore': 'personalHome.recoverRestore',
      erase: 'personalHome.erase',
    } as const;
    const action = actionByCommand[subcommand as keyof typeof actionByCommand];
    if (!action) throw Object.assign(new Error(`--ssh is not supported by home ${subcommand}.`), { code: 'invalid_params' });
    let personalHomeOperation: SystemTaskJsonObject | undefined;
    if (subcommand === 'status' || subcommand === 'recover-restore' || subcommand === 'erase') {
      if (args.length > 0) throw Object.assign(new Error(`Unknown home ${subcommand} arguments: ${args.join(' ')}`), { code: 'invalid_params' });
    } else if (subcommand === 'backup') {
      const output = takeFlagValue(args, '--output');
      if (output.rest.length > 0) throw Object.assign(new Error(`Unknown home backup arguments: ${output.rest.join(' ')}`), { code: 'invalid_params' });
      if (output.value !== null) personalHomeOperation = { outputPath: requirePath(output.value, 'backup output path', deps) };
    } else {
      if (args.length !== 1) throw Object.assign(new Error(`Usage: happier home ${subcommand} --ssh user@host PATH${subcommand === 'restore' ? ' [--yes]' : ''}`), { code: 'invalid_params' });
      personalHomeOperation = { archivePath: requirePath(args[0], 'backup archive path', deps) };
    }
    const runRemoteAction = async (
      remoteAction: (typeof actionByCommand)[keyof typeof actionByCommand],
      operation?: SystemTaskJsonObject,
    ): Promise<SystemTaskJsonValue> => await runTask({
      runner: deps.createRunner(runtime),
      spec: {
        protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
        kind: 'remote.ssh.manageHost.v1',
        params: {
          action: remoteAction,
          channel: runtime.channel,
          relayRuntime: runtime,
          ssh: { target: sshFlag.value, auth: 'agent', ...sshHostTrust },
          ...(operation ? { personalHomeOperation: operation } : {}),
        },
      },
      json: false,
      visible: false,
      signal,
      sleep: deps.sleep,
      onEvent: (event) => {
        if (event.type === 'warning' && event.message) console.warn(event.message);
      },
      onPrompt: async (prompt, message) => {
        // A pre-erase backup already bound this erase to the previous host
        // identity, so a replacement key ends the operation outright — not even
        // an interactive confirmation can re-point it at another host.
        if (prompt.kind === 'ssh.replaceHostKey' && remotePreEraseTarget !== null) {
          return { trusted: false };
        }
        const { answerSshHostTrustPrompt, isSshHostTrustPromptKind } = await import('./sshHostTrustPrompt');
        if (isSshHostTrustPromptKind(prompt.kind)) {
          return await answerSshHostTrustPrompt({
            prompt: { kind: prompt.kind, data: prompt.data },
            assumeYes: yesFlag.present,
            interactive,
            message,
            confirm: async (promptMessage) => await confirmYesNo({
              message: `${promptMessage}\nTrust this host key?`,
              deps,
              ...(signal ? { signal } : {}),
            }),
          });
        }
        if (prompt.kind.startsWith('personal_home.confirm_remote_')) {
          const data = prompt.data;
          const paths = Array.isArray(data.paths) ? data.paths.filter((path): path is string => typeof path === 'string') : [];
          const expectedTarget = remotePreEraseTarget;
          if (expectedTarget !== null && data.sshHost !== expectedTarget.sshHost) {
            eraseTargetDriftedAfterBackup = true;
            return { confirmed: false };
          }
          if (data.sshHost !== sshFlag.value
            || typeof data.homeServerIdentityId !== 'string' || !data.homeServerIdentityId.trim()
            || typeof data.canonicalServerUrl !== 'string' || !data.canonicalServerUrl.trim()
            || !Array.isArray(data.paths) || paths.length !== data.paths.length || paths.length === 0
            || (data.estimatedBytes !== null && (typeof data.estimatedBytes !== 'number' || !Number.isSafeInteger(data.estimatedBytes) || data.estimatedBytes < 0))) {
            return { confirmed: false };
          }
          if (expectedTarget !== null && (
            data.sshHost !== expectedTarget.sshHost
            || data.canonicalServerUrl !== expectedTarget.canonicalServerUrl
            || data.homeServerIdentityId !== expectedTarget.homeServerIdentityId
            || paths.length !== expectedTarget.paths.length
            || paths.some((path, index) => path !== expectedTarget.paths[index])
          )) {
            eraseTargetDriftedAfterBackup = true;
            return { confirmed: false };
          }
          if (yesFlag.present) return { confirmed: true };
          if (!interactive) return { confirmed: false };
          return { confirmed: await confirmYesNo({
            message: [
              `Confirm ${subcommand} on remote SSH host ${sshFlag.value}?`,
              `Home: ${data.canonicalServerUrl}`,
              `Home identity: ${data.homeServerIdentityId}`,
              ...paths.map((path) => `- ${path}`),
              `Estimated owned bytes: ${data.estimatedBytes === null ? 'unknown' : String(data.estimatedBytes)}`,
            ].join('\n'),
            deps,
            ...(signal ? { signal } : {}),
          }) };
        }
        throw Object.assign(new Error(`Remote Personal Home operation requires unsupported input: ${prompt.kind}`), { code: 'prompt_required' });
      },
    });
    const readRemotePersonalHomeFacts = (value: SystemTaskJsonValue, remoteAction: string): SystemTaskJsonObject => {
      if (!isRecord(value) || value.action !== remoteAction || !isRecord(value.personalHome)) {
        throw Object.assign(new Error('Remote Personal Home operation returned an invalid result.'), { code: 'invalid_cli_response' });
      }
      return value.personalHome;
    };
    if (subcommand === 'erase') {
      const backupOutputPath = await resolvePreEraseBackupOutputPath();
      if (backupOutputPath !== null) {
        const beforeBackup = readRemotePersonalHomeFacts(
          await runRemoteAction('personalHome.status'),
          'personalHome.status',
        );
        const purpose = isRecord(beforeBackup.purpose) ? beforeBackup.purpose : null;
        const identity = isRecord(beforeBackup.identity) ? beforeBackup.identity : null;
        const storage = isRecord(beforeBackup.storage) ? beforeBackup.storage : null;
        const rawPaths = storage?.ownedErasePaths;
        const paths = Array.isArray(rawPaths)
          ? rawPaths.filter((path): path is string => typeof path === 'string' && path.trim().length > 0)
          : [];
        const estimatedBytes = storage?.estimatedOwnedBytes;
        if (purpose?.kind !== 'personal-home'
          || typeof purpose.canonicalServerUrl !== 'string' || !purpose.canonicalServerUrl.trim()
          || typeof identity?.homeServerIdentityId !== 'string' || !identity.homeServerIdentityId.trim()
          || !Array.isArray(rawPaths) || paths.length !== rawPaths.length || paths.length === 0
          || (estimatedBytes !== null && (typeof estimatedBytes !== 'number' || !Number.isSafeInteger(estimatedBytes) || estimatedBytes < 0))) {
          throw Object.assign(
            new Error('Remote Personal Home inspection did not resolve the exact erase target; no backup or erase was started.'),
            { code: 'personal_home_inspection_incomplete' },
          );
        }
        remotePreEraseTarget = {
          sshHost: sshFlag.value,
          canonicalServerUrl: purpose.canonicalServerUrl.trim(),
          homeServerIdentityId: identity.homeServerIdentityId.trim(),
          paths,
        };
        const backup = readRemotePersonalHomeFacts(
          await runRemoteAction('personalHome.backup', { outputPath: backupOutputPath }),
          'personalHome.backup',
        );
        if (!json) printSafeFacts(backup, 'Backup');
        const verification = readRemotePersonalHomeFacts(
          await runRemoteAction('personalHome.verifyBackup', { archivePath: backupOutputPath }),
          'personalHome.verifyBackup',
        );
        preEraseVerifiedIdentity = await readVerifiedPreEraseBackupIdentity(backup, verification, backupOutputPath);
        if (preEraseVerifiedIdentity !== remotePreEraseTarget.homeServerIdentityId) {
          throw Object.assign(
            new Error('The verified backup identity does not match the inspected remote Personal Home; erase was not started.'),
            { code: 'identity_mismatch' },
          );
        }
      }
    }
    const remoteData = await runRemoteAction(action, personalHomeOperation).catch(failOnEraseTargetDrift);
    if (!isRecord(remoteData) || remoteData.action !== action || !isRecord(remoteData.personalHome)) {
      throw Object.assign(new Error('Remote Personal Home operation returned an invalid result.'), { code: 'invalid_cli_response' });
    }
    const restoreFailure = getRestoreOutcomeFailure(subcommand, remoteData.personalHome);
    if (!json) {
      printSafeFacts(remoteData.personalHome,
        subcommand === 'backup' ? 'Backup' : subcommand === 'restore' ? 'Restore' : subcommand === 'erase' ? 'Erase' : undefined,
        subcommand === 'status' ? `${readCliToolName()} home recover-restore --channel ${runtime.channel} --mode ${runtime.mode} --ssh ${sshFlag.value}` : undefined);
    }
    if (restoreFailure) throw restoreFailure;
    if (json) {
      await printJsonEnvelope({ ok: true, kind: 'personal_home_remote_operation', data: remoteData }, { exitCode: 0 });
    }
    if (subcommand === 'erase' && remoteData.personalHome.outcome === 'partial') {
      throw Object.assign(new Error('Remote Personal Home erase was only partially completed.'), { code: 'personal_home_erase_incomplete' });
    }
    return;
  }
  const runner = deps.createRunner(runtime);
  let remoteApproval: ReturnType<typeof parseRemotePersonalHomeApprovalInput> | null | undefined;
  const readRemoteApproval = async () => {
    if (remoteApproval !== undefined) return remoteApproval;
    try {
      const { parseRemotePersonalHomeApprovalInput: parseApprovalInput } = await import('@happier-dev/cli-common/systemTasks');
      remoteApproval = parseApprovalInput(await (deps.readApprovalInput?.() ?? Promise.reject(new Error('Approval input is unavailable.'))));
    } catch {
      remoteApproval = null;
    }
    return remoteApproval;
  };
  const approvalMatches = async (params: Readonly<{
    operation: 'restore' | 'recover-restore' | 'erase';
    canonicalServerUrl: string;
    homeServerIdentityId: string;
    paths: readonly string[];
    estimatedBytes: number | null;
  }>): Promise<boolean> => {
    const approval = await readRemoteApproval();
    return approval !== null
      && approval.operation === params.operation
      && approval.canonicalServerUrl === params.canonicalServerUrl
      && approval.homeServerIdentityId === params.homeServerIdentityId
      && approval.estimatedBytes === params.estimatedBytes
      && approval.paths.length === params.paths.length
      && approval.paths.every((path, index) => path === params.paths[index]);
  };
  const onPrompt = async (prompt: Readonly<{ kind: string; data: SystemTaskJsonObject }>): Promise<unknown> => {
    if (prompt.kind !== 'personal_home.confirm_erase.v1') {
      throw Object.assign(new Error(`Unsupported Personal Home task prompt: ${prompt.kind}`), { code: 'prompt_required' });
    }
    const rawPaths = prompt.data.paths;
    const paths = Array.isArray(rawPaths)
      ? rawPaths.filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      : [];
    const estimatedBytes = prompt.data.estimatedBytes;
    const previewComplete = prompt.data.previewComplete;
    const previewReason = prompt.data.previewReason;
    const canonicalServerUrl = typeof prompt.data.canonicalServerUrl === 'string' ? prompt.data.canonicalServerUrl.trim() : '';
    const homeServerIdentityId = prompt.data.homeServerIdentityId === null
      || (typeof prompt.data.homeServerIdentityId === 'string' && prompt.data.homeServerIdentityId.trim().length > 0)
      ? prompt.data.homeServerIdentityId
      : undefined;
    if (!Array.isArray(rawPaths)
      || paths.length !== rawPaths.length
      || paths.length === 0
      || !canonicalServerUrl
      || homeServerIdentityId === undefined
      || previewComplete !== true
      || previewReason !== null
      || (estimatedBytes !== null && (typeof estimatedBytes !== 'number' || !Number.isFinite(estimatedBytes) || estimatedBytes < 0))) {
      return { confirmed: false };
    }
    if (preEraseVerifiedIdentity !== null && homeServerIdentityId !== preEraseVerifiedIdentity) {
      eraseTargetDriftedAfterBackup = true;
      return { confirmed: false };
    }
    const verifiedBackupPath = verifiedLocalPreEraseBackupPath;
    if (verifiedBackupPath !== null) {
      const { isHappierRuntimePathWithinRoot } = await import('@happier-dev/cli-common/happierRuntime');
      if (paths.some((owned) => isHappierRuntimePathWithinRoot(verifiedBackupPath, owned))) {
        eraseTargetDriftedAfterBackup = true;
        return { confirmed: false };
      }
    }
    if (approvalStdinFlag.present) {
      return { confirmed: typeof homeServerIdentityId === 'string' && await approvalMatches({
        operation: 'erase', canonicalServerUrl, homeServerIdentityId, paths, estimatedBytes,
      }) };
    }
    if (yesFlag.present) return { confirmed: true };
    if (!interactive) return { confirmed: false };
    return { confirmed: await confirmYesNo({
      message: [
        'Permanently erase the owner-validated Personal Home paths below?',
        `Home: ${canonicalServerUrl}`,
        `Home identity: ${homeServerIdentityId ?? 'unavailable'}`,
        ...paths.map((path) => `- ${path}`),
        `Estimated owned bytes: ${estimatedBytes === null ? 'unknown' : String(estimatedBytes)}`,
      ].join('\n'),
      deps,
      ...(signal ? { signal } : {}),
    }) };
  };
  const { PERSONAL_HOME_SYSTEM_TASK_KINDS } = await import('@happier-dev/cli-common/systemTasks');
  const run = async (
    spec: SystemTaskSpec,
    visible = true,
    operation?: PersonalHomeOperationLabel,
    projectData?: (data: SystemTaskJsonValue) => SystemTaskJsonValue,
    recoveryCommand?: string,
  ): Promise<SystemTaskJsonValue> => {
    const data = await runTask({ runner, spec, json, visible, signal, sleep: deps.sleep, onPrompt, projectData });
    if (visible && !json) printSafeFacts(data, operation, recoveryCommand);
    return data;
  };
  const purposeParams = { runner, signal, sleep: deps.sleep, runtime };
  // Replacement restores and moves can start on a computer that has only the CLI.
  const purpose = subcommand === 'restore' || (subcommand === 'relocation-destination' && args[0] === 'status')
    ? await readPersonalHomePurposeIfInstalled(purposeParams)
    : await readPersonalHomePurpose(purposeParams);

  if (subcommand === 'relocation-destination') {
    const action = args[0];
    args = args.slice(1);
    const operationIdFlag = takeFlagValue(args, '--operation-id');
    args = operationIdFlag.rest;
    const operationId = operationIdFlag.value?.trim() ?? '';
    if (!operationId) throw new Error('Relocation destination operation requires --operation-id.');
    if (action === 'status' || action === 'abort') {
      if (args.length > 0) throw new Error(`Unknown relocation destination ${action} arguments: ${args.join(' ')}`);
      await run(taskSpec(
        action === 'status'
          ? PERSONAL_HOME_SYSTEM_TASK_KINDS.relocationDestinationStatus
          : PERSONAL_HOME_SYSTEM_TASK_KINDS.relocationDestinationAbort,
        purpose,
        runtime,
        { operationId },
      ));
      return;
    }
    if (action === 'stage' || action === 'cleanup-upload') {
      const archiveFlag = takeFlagValue(args, '--archive');
      const prepareUploadFlag = takeFlag(archiveFlag.rest, '--prepare-upload');
      if (action === 'cleanup-upload' || prepareUploadFlag.present) {
        let data: SystemTaskJsonObject;
        if (action === 'cleanup-upload') {
          if (args.length > 0) throw new Error('Relocation upload cleanup accepts only --operation-id.');
          try {
            await (deps.cleanupRelocationUpload ?? DEFAULT_DEPS.cleanupRelocationUpload!)({ operationId });
            data = { operationId };
          } catch {
            data = { operationId, transferCleanupNeedsAttention: true };
          }
        } else {
          if (archiveFlag.value !== null || prepareUploadFlag.rest.length > 0) {
            throw new Error('Relocation upload preparation accepts only --operation-id and --prepare-upload.');
          }
          const prepared = await (deps.prepareRelocationUpload ?? DEFAULT_DEPS.prepareRelocationUpload!)({ operationId });
          data = { operationId: prepared.operationId, uploadLocator: prepared.uploadLocator };
        }
        await writeJsonStdout({
          kind: 'personal_home_task_result',
          protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
          result: {
            protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
            taskId: `relocation-upload:${operationId}`,
            ok: true,
            data,
          },
        });
        return;
      }
      const digestFlag = takeFlagValue(prepareUploadFlag.rest, '--bundle-sha256');
      const homeIdFlag = takeFlagValue(digestFlag.rest, '--expected-home-id');
      const canonicalUrlFlag = takeFlagValue(homeIdFlag.rest, '--expected-canonical-server-url');
      const revisionFlag = takeFlagValue(canonicalUrlFlag.rest, '--source-descriptor-revision');
      if (revisionFlag.rest.length > 0) throw new Error(`Unknown relocation destination stage arguments: ${revisionFlag.rest.join(' ')}`);
      const sourceDescriptorRevision = Number(revisionFlag.value);
      if (!Number.isSafeInteger(sourceDescriptorRevision) || sourceDescriptorRevision < 1) {
        throw new Error('Relocation destination stage requires a positive --source-descriptor-revision.');
      }
      const stageParams = {
        operationId,
        bundleSha256: digestFlag.value ?? '',
        expectedHomeServerIdentityId: homeIdFlag.value ?? '',
        expectedCanonicalServerUrl: canonicalUrlFlag.value ?? '',
        sourceDescriptorRevision,
      };
      if (archiveFlag.value !== null) {
        await run(taskSpec(PERSONAL_HOME_SYSTEM_TASK_KINDS.relocationDestinationStage, purpose, runtime, {
          ...stageParams,
          archivePath: requirePath(archiveFlag.value, 'relocation bundle path', deps),
        }));
        return;
      }
      let data: SystemTaskJsonValue | undefined;
      let stageError: unknown;
      let cleanupNeedsAttention = false;
      try {
        // Consumption and the stage task both own the reserved destination-side
        // transfer directory; the exact reservation is cleaned even when either
        // fails.
        const { archivePath } = await (deps.consumeRelocationUpload ?? DEFAULT_DEPS.consumeRelocationUpload!)({
          operationId,
        });
        data = await runTask({
          runner,
          spec: taskSpec(PERSONAL_HOME_SYSTEM_TASK_KINDS.relocationDestinationStage, purpose, runtime, {
            ...stageParams,
            archivePath,
          }),
          json: false,
          visible: false,
          signal,
          sleep: deps.sleep,
          onPrompt,
        });
      } catch (error) {
        stageError = error;
      } finally {
        try {
          await (deps.cleanupRelocationUpload ?? DEFAULT_DEPS.cleanupRelocationUpload!)({ operationId });
        } catch {
          cleanupNeedsAttention = true;
        }
      }
      if (stageError !== undefined) {
        if (cleanupNeedsAttention) {
          const { PersonalHomeRelocationTransferCleanupError } = await import('@happier-dev/cli-common/firstPartyRuntime');
          throw new PersonalHomeRelocationTransferCleanupError(stageError);
        }
        throw stageError;
      }
      if (data === undefined) throw new Error('Relocation destination stage returned no result.');
      const resultData = cleanupNeedsAttention && isRecord(data)
        ? { ...data, transferCleanupNeedsAttention: true }
        : data;
      await writeJsonStdout({
        kind: 'personal_home_task_result',
        protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
        result: {
          protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
          taskId: `relocation-stage:${operationId}`,
          ok: true,
          data: resultData,
        },
      });
      return;
    }
    if (action === 'commit') {
      const descriptorFlag = takeFlagValue(args, '--published-descriptor-json');
      if (descriptorFlag.rest.length > 0) throw new Error(`Unknown relocation destination commit arguments: ${descriptorFlag.rest.join(' ')}`);
      let publishedDescriptor: SystemTaskJsonValue;
      try {
        const { SystemTaskJsonValueSchema } = await import('@happier-dev/protocol/system/tasks/spec');
        publishedDescriptor = SystemTaskJsonValueSchema.parse(JSON.parse(descriptorFlag.value ?? ''));
      } catch {
        throw new Error('Relocation destination commit requires valid --published-descriptor-json.');
      }
      await run(taskSpec(PERSONAL_HOME_SYSTEM_TASK_KINDS.relocationDestinationCommit, purpose, runtime, {
        operationId,
        publishedDescriptor,
      }));
      return;
    }
    throw new Error('Usage: happier home relocation-destination <stage|status|commit|abort> --operation-id ID ... --json');
  }
  if (!purpose && subcommand === 'restore') {
    if (args.length !== 1) throw new Error('Usage: happier home restore PATH [--yes]');
    const archivePath = requirePath(args[0], 'backup archive path', deps);
    const { withVerifiedPersonalHomeRestoreArchive } = await import('@happier-dev/cli-common/firstPartyRuntime');
    await withVerifiedPersonalHomeRestoreArchive(archivePath, async (backup) => {
      if (!backup.canonicalServerUrl) {
        throw Object.assign(new Error('The backup has no Home address for a replacement installation.'), { code: 'invalid_backup_manifest' });
      }
      const restoredPurpose = { kind: 'personal-home', canonicalServerUrl: backup.canonicalServerUrl } as const;
      if (!json) console.log(`Make the backup address ${backup.canonicalServerUrl} reachable on this computer so your devices can reconnect.`);
      await run(taskSpec('relay.runtime.installOrUpdate.v1', restoredPurpose, runtime, {
        expectedPersonalHomeState: { installed: false, canonicalServerUrl: null, dataPresent: false },
      }), false);
      const result = await run(taskSpec(PERSONAL_HOME_SYSTEM_TASK_KINDS.restore, restoredPurpose, runtime, {
        archivePath: backup.archivePath,
        expectedHomeServerIdentityId: backup.homeServerIdentityId,
      }), true, 'Restore');
      reportLocalRestoreOutcome(subcommand, result, json);
      printOldComputerAdvice(json);
    });
    return;
  }
  if (!purpose) throw noHomeOnThisComputer();

  if (subcommand === 'status') {
    if (args.length > 0) throw new Error(`Unknown home status arguments: ${args.join(' ')}`);
    await run(taskSpec(PERSONAL_HOME_SYSTEM_TASK_KINDS.inspect, purpose, runtime), true, undefined, (data) => (
      isRecord(data) ? { ...data, purpose } : data
    ), `${readCliToolName()} home recover-restore --channel ${runtime.channel} --mode ${runtime.mode}`);
    return;
  }

  if (subcommand === 'backup') {
    const output = takeFlagValue(args, '--output');
    args = output.rest;
    if (args.length > 0) throw new Error(`Unknown home backup arguments: ${args.join(' ')}`);
    const outputPath = output.value === null ? null : requirePath(output.value, 'backup output path', deps);
    await run(taskSpec(PERSONAL_HOME_SYSTEM_TASK_KINDS.backup, purpose, runtime, outputPath ? { outputPath } : {}), true, 'Backup');
    return;
  }

  if (subcommand === 'verify-backup') {
    if (args.length !== 1) throw new Error('Usage: happier home verify-backup PATH');
    const archivePath = requirePath(args[0], 'backup archive path', deps);
    await run(taskSpec(PERSONAL_HOME_SYSTEM_TASK_KINDS.verifyBackup, purpose, runtime, { archivePath }));
    return;
  }

  if (subcommand === 'restore') {
    if (args.length !== 1) throw new Error('Usage: happier home restore PATH [--yes]');
    const archivePath = requirePath(args[0], 'backup archive path', deps);
    const inspection = await run(taskSpec(PERSONAL_HOME_SYSTEM_TASK_KINDS.inspect, purpose, runtime));
    const destinationEmpty = isRecord(inspection)
      && isRecord(inspection.storage)
      && inspection.storage.destinationEmpty === true;
    const destinationNonEmpty = isRecord(inspection)
      && isRecord(inspection.storage)
      && inspection.storage.destinationEmpty === false;
    if (!destinationEmpty && !destinationNonEmpty) {
      throw Object.assign(new Error('Personal Home inspection did not establish whether the restore destination is empty.'), { code: 'personal_home_inspection_incomplete' });
    }
    const verification = await run(taskSpec(PERSONAL_HOME_SYSTEM_TASK_KINDS.verifyBackup, purpose, runtime, { archivePath }));
    if (!isRecord(verification) || !isRecord(verification.manifest)) {
      throw Object.assign(new Error('Backup verification did not return a valid manifest; restore was not started.'), { code: 'invalid_backup_manifest' });
    }
    if (verification.identityMatchesCurrentHome === 'mismatch'
      || (verification.identityMatchesCurrentHome !== 'match' && !destinationEmpty)) {
      throw Object.assign(new Error('Backup identity does not match this Personal Home; restore was not started.'), { code: 'identity_mismatch' });
    }
    if (verification.manifest.format !== 'happier-personal-home-backup' || verification.manifest.version !== 1) {
      throw Object.assign(new Error('Backup schema is unsupported; restore was not started.'), { code: 'unsupported_backup_schema' });
    }
    if (destinationNonEmpty) {
      const identity = isRecord(inspection.identity) && typeof inspection.identity.homeServerIdentityId === 'string'
        ? inspection.identity.homeServerIdentityId
        : '';
      const paths = isRecord(inspection.storage) && Array.isArray(inspection.storage.ownedErasePaths)
        ? inspection.storage.ownedErasePaths.filter((path): path is string => typeof path === 'string' && path.trim().length > 0)
        : [];
      const estimatedBytes = isRecord(inspection.storage)
        && (inspection.storage.estimatedOwnedBytes === null || typeof inspection.storage.estimatedOwnedBytes === 'number')
        ? inspection.storage.estimatedOwnedBytes
        : null;
      const remotelyApproved = approvalStdinFlag.present && identity && paths.length > 0
        ? await approvalMatches({
            operation: 'restore', canonicalServerUrl: purpose.canonicalServerUrl,
            homeServerIdentityId: identity, paths, estimatedBytes,
          })
        : false;
      if (approvalStdinFlag.present && !remotelyApproved) {
        throw Object.assign(new Error('Remote restore approval no longer matches the current Personal Home.'), { code: 'confirmation_required' });
      }
      if (!remotelyApproved) {
        await confirmDestructive({
          yes: yesFlag.present,
          interactive: deps.isInteractiveTerminal() && !json,
          prompt: 'Restore this verified backup and overwrite the current Personal Home data?',
          nonInteractiveMessage: 'Non-interactive restore into a non-empty Personal Home requires --yes after successful backup verification.',
          deps,
          ...(signal ? { signal } : {}),
        });
      }
    }
    const expectedHomeServerIdentityId = typeof verification.manifest.homeServerIdentityId === 'string'
      ? verification.manifest.homeServerIdentityId
      : '';
    if (!expectedHomeServerIdentityId) throw Object.assign(new Error('Verified backup is missing its Home identity.'), { code: 'invalid_backup_manifest' });
    const result = await run(taskSpec(PERSONAL_HOME_SYSTEM_TASK_KINDS.restore, purpose, runtime, {
      archivePath,
      ...(destinationNonEmpty ? { confirmOverwrite: true } : {}),
      expectedHomeServerIdentityId,
    }), true, 'Restore');
    reportLocalRestoreOutcome(subcommand, result, json);
    if (destinationEmpty) printOldComputerAdvice(json);
    return;
  }

  if (subcommand === 'recover-restore') {
    if (args.length > 0) throw new Error(`Unknown home recover-restore arguments: ${args.join(' ')}`);
    const inspection = await run(taskSpec(PERSONAL_HOME_SYSTEM_TASK_KINDS.inspect, purpose, runtime));
    const { status, phase, affectedTargets } = readRestoreRecoveryFacts(inspection);
    if (status === 'none') {
      if (!json) console.log('No interrupted Personal Home restore needs recovery.');
      return;
    }
    if (status === 'ambiguous') {
      throw Object.assign(new Error(`Restore recovery is ambiguous. Repair is required before mutation. Affected targets: ${affectedTargets.join(', ') || 'unknown'}`), { code: 'restore_recovery_ambiguous' });
    }
    if ((status !== 'rollback_available' && status !== 'finalization_available') || affectedTargets.length === 0) {
      throw Object.assign(new Error('Personal Home inspection returned an invalid restore recovery state.'), { code: 'personal_home_inspection_incomplete' });
    }
    if (!json) console.log([
      status === 'finalization_available' || phase === 'prepared' ? 'Restore cleanup is available for:' : 'Restore rollback is available for:',
      ...affectedTargets.map((target) => `- ${target}`),
    ].join('\n'));
    const inspectionRecord = isRecord(inspection) ? inspection : null;
    const recoveryIdentity = isRecord(inspectionRecord?.identity) && typeof inspectionRecord.identity.homeServerIdentityId === 'string'
      ? inspectionRecord.identity.homeServerIdentityId
      : '';
    const recoveryBytes = isRecord(inspectionRecord?.storage)
      && (inspectionRecord.storage.estimatedOwnedBytes === null || typeof inspectionRecord.storage.estimatedOwnedBytes === 'number')
      ? inspectionRecord.storage.estimatedOwnedBytes
      : null;
    const remotelyApproved = approvalStdinFlag.present && recoveryIdentity
      ? await approvalMatches({
          operation: 'recover-restore', canonicalServerUrl: purpose.canonicalServerUrl,
          homeServerIdentityId: recoveryIdentity, paths: affectedTargets, estimatedBytes: recoveryBytes,
        })
      : false;
    if (approvalStdinFlag.present && !remotelyApproved) {
      throw Object.assign(new Error('Remote restore-recovery approval no longer matches the current Personal Home.'), { code: 'confirmation_required' });
    }
    if (!remotelyApproved) {
      await confirmDestructive({
        yes: yesFlag.present,
        interactive,
        prompt: status === 'finalization_available'
          ? 'Finish recovery and keep the restored Home data?'
          : phase === 'prepared'
            ? 'Clear the staged restore and keep the current Home data?'
            : 'Roll back the interrupted restore using the retained recovery material?',
        nonInteractiveMessage: 'Non-interactive restore recovery requires --yes.',
        deps,
        ...(signal ? { signal } : {}),
      });
    }
    const result = await run(taskSpec(PERSONAL_HOME_SYSTEM_TASK_KINDS.restore, purpose, runtime, { action: 'recover' }));
    reportLocalRestoreOutcome(subcommand, result, json);
    return;
  }

  if (subcommand === 'erase') {
    if (args.length > 0) {
      throw Object.assign(new Error(`Unknown home erase arguments: ${args.join(' ')}`), { code: 'invalid_params' });
    }
    const backupOutputPath = await resolvePreEraseBackupOutputPath();
    if (backupOutputPath !== null) {
      const inspection = await run(taskSpec(PERSONAL_HOME_SYSTEM_TASK_KINDS.inspect, purpose, runtime));
      const ownedErasePaths = isRecord(inspection) && isRecord(inspection.storage) && Array.isArray(inspection.storage.ownedErasePaths)
        ? inspection.storage.ownedErasePaths.filter((path): path is string => typeof path === 'string' && path.trim().length > 0)
        : [];
      if (ownedErasePaths.length === 0) {
        throw Object.assign(
          new Error('Personal Home inspection did not resolve the erase target paths; no backup or erase was started.'),
          { code: 'personal_home_inspection_incomplete' },
        );
      }
      // A backup written inside the erased data would be deleted by this very operation,
      // so the destination is validated against the owner's exact target set first.
      const { isHappierRuntimePathWithinRoot } = await import('@happier-dev/cli-common/happierRuntime');
      if (ownedErasePaths.some((owned) => isHappierRuntimePathWithinRoot(backupOutputPath, owned))) {
        throw Object.assign(
          new Error(`The pre-erase backup destination is inside the Personal Home data this erase deletes: ${backupOutputPath}`),
          { code: 'backup_output_required' },
        );
      }
      const backup = await run(
        taskSpec(PERSONAL_HOME_SYSTEM_TASK_KINDS.backup, purpose, runtime, { outputPath: backupOutputPath }),
        true,
        'Backup',
      );
      const verification = await run(
        taskSpec(PERSONAL_HOME_SYSTEM_TASK_KINDS.verifyBackup, purpose, runtime, { archivePath: backupOutputPath }),
      );
      const verifiedIdentity = await readVerifiedPreEraseBackupIdentity(backup, verification, backupOutputPath);
      const refreshed = await readPersonalHomePurpose({ runner, signal, sleep: deps.sleep, runtime });
      if (refreshed.canonicalServerUrl !== purpose.canonicalServerUrl) {
        throw Object.assign(
          new Error('The managed Personal Home changed after the verified backup; nothing was erased.'),
          { code: 'identity_mismatch' },
        );
      }
      preEraseVerifiedIdentity = verifiedIdentity;
      verifiedLocalPreEraseBackupPath = backupOutputPath;
    }
    const result = await run(taskSpec(PERSONAL_HOME_SYSTEM_TASK_KINDS.erase, purpose, runtime), true, 'Erase')
      .catch(failOnEraseTargetDrift);
    if (isRecord(result) && result.outcome === 'partial') {
      throw Object.assign(
        new Error(result.error === undefined
          ? 'Personal Home erase was only partially completed.'
          : `Personal Home erase was only partially completed: ${String(result.error)}`),
        { code: 'personal_home_erase_incomplete', personalHomeTaskFailure: true },
      );
    }
    return;
  }

  throw new Error(`Unknown home subcommand: ${subcommand}`);
}

async function parseRemotePersonalHomeCreateTaskData(
  value: SystemTaskJsonValue,
): Promise<Omit<PersonalHomeCreateResult, 'channel' | 'mode' | 'accountServiceLink' | 'invokingClientEnrollment' | 'pairing'> & Readonly<{
  pairing: RemoteHomePairingResult;
  invokingClientEnrollment: Readonly<{ kind: 'enrolled' | 'failed' | 'not_requested' }>;
}>> {
  if (!isRecord(value) || value.action !== 'personalHome.create' || !isRecord(value.personalHome)) {
    throw Object.assign(new Error('Remote Personal Home task returned an invalid result.'), { code: 'invalid_cli_response' });
  }
  const { HomeConnectionDescriptorV1Schema } = await import('@happier-dev/protocol/auth/accountDirectory');
  const data = value.personalHome;
  const descriptor = HomeConnectionDescriptorV1Schema.safeParse(data.descriptor);
  const { parseDirectHomeQrResult } = await import('@happier-dev/cli-common/homeEnrollment');
  const pairing = isRecord(data.pairing) && data.pairing.kind === 'not_requested' && Object.keys(data.pairing).length === 1
    ? { kind: 'not_requested' } as const
    : parseDirectHomeQrResult(data.pairing);
  const invokingClientEnrollment = parseRemoteInvokingClientEnrollmentResult(data.invokingClientEnrollment);
  if (data.status !== 'complete'
    || typeof data.homeServerIdentityId !== 'string'
    || typeof data.canonicalServerUrl !== 'string'
    || typeof data.accountCreated !== 'boolean'
    || !descriptor.success
    || !pairing
    || !invokingClientEnrollment
    || descriptor.data.homeServerIdentityId !== data.homeServerIdentityId
    || descriptor.data.canonicalServerUrl !== data.canonicalServerUrl) {
    throw Object.assign(new Error('Remote Personal Home task returned invalid identity or descriptor facts.'), { code: 'invalid_cli_response' });
  }
  return {
    status: 'complete',
    homeServerIdentityId: data.homeServerIdentityId,
    canonicalServerUrl: data.canonicalServerUrl,
    accountCreated: data.accountCreated,
    descriptor: descriptor.data,
    pairing,
    invokingClientEnrollment,
  };
}

function parseRemoteInvokingClientEnrollmentResult(
  value: unknown,
): Readonly<{ kind: 'enrolled' | 'failed' | 'not_requested' }> | null {
  if (!isRecord(value) || Object.keys(value).length !== 1) return null;
  return value.kind === 'enrolled' || value.kind === 'failed' || value.kind === 'not_requested'
    ? { kind: value.kind }
    : null;
}

export async function handleHomeCliCommand(
  context: CommandContext,
  deps: HomeCommandDeps = DEFAULT_DEPS,
): Promise<void> {
  const json = wantsJson(context.args);
  try {
    await handleHomeCommand(context.args.slice(1), deps, context.signal, context.explicitServerSelection?.activeServerId);
  } catch (error) {
    const errorRecord = isRecord(error) ? error : null;
    const rawCode = typeof errorRecord?.code === 'string' ? errorRecord.code : null;
    const expectedHomeCodes = new Set([
      'cancelled',
      'purpose_not_personal_home',
      'personal_home_status_incomplete',
      'confirmation_required',
      'confirmation_declined',
      'interactive_required',
      'identity_mismatch',
      'unsupported_backup_schema',
      'invalid_backup_manifest',
      'invalid_backup_result',
      'backup_output_required',
      'personal_home_inspection_incomplete',
      'personal_home_restore_incomplete',
      'personal_home_erase_incomplete',
      'home_create_reconciliation_failed',
      'restore_recovery_ambiguous',
      'invalid_runtime_target',
      'invalid_params',
      'pair_device_unavailable',
      'link_account_unavailable',
      'pairing_expired',
      'update_required',
      'invalid_pairing_request',
      'pairing_failed',
      'relink_required',
      'home_profile_unavailable',
      'home_credentials_unavailable',
      'account_service_credentials_unavailable',
      'home_transport_unavailable',
      'HOME_CREDENTIAL_DESTINATION_UNVERIFIED',
      'credential_request_redirect_refused',
      'organization_policy_locked',
      'link_account_failed',
      AccountServiceContentKeyMissingError.code,
    ]);
    const mapped = rawCode && (errorRecord?.personalHomeTaskFailure === true || expectedHomeCodes.has(rawCode))
      ? { code: rawCode, unexpected: false, ...(error instanceof Error && error.message ? { message: error.message } : {}) }
      : (await import('@/cli/control/controlErrorMapping')).mapUnknownErrorToControlError(error);
    if (json) {
      await printJsonEnvelope({
        ok: false,
        kind: 'personal_home_operation',
        error: {
          code: mapped.code,
          ...(mapped.message ? { message: mapped.message } : {}),
          ...(rawCode === 'personal_home_restore_incomplete'
            && (errorRecord?.outcome === 'rolled_back' || errorRecord?.outcome === 'recovery_required')
            ? { outcome: errorRecord.outcome }
            : {}),
          ...(rawCode === 'personal_home_relocation_incomplete'
            && errorRecord?.status === 'pending'
            && (errorRecord.recoveryAction === 'finish_move' || errorRecord.recoveryAction === 'return_to_source')
            ? { status: errorRecord.status, recoveryAction: errorRecord.recoveryAction }
            : {}),
        },
      }, { exitCode: mapped.unexpected ? 2 : 1 });
      return;
    }
    console.error(errorFrame('Error:', [error instanceof Error ? error.message : 'Unknown error']));
    process.exitCode = typeof process.exitCode === 'number' && process.exitCode > 1 ? process.exitCode : 1;
  }
}
