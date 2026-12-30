import {
  parseHomeTargetInput,
  createTransferableHomeTargetInput,
  type HomeTargetInput,
} from '@happier-dev/cli-common/homeTarget';
import type { HostedManagedPairingPreparationSchema } from '@happier-dev/cli-common/systemTasks';
import { MachineEnrollmentCorrelationV1Schema, ManagedEnrollmentMachineMetadataV1Schema, ManagedBootstrapRegistrationV1Schema, type ManagedBootstrapRegistrationV1, type MachineEnrollmentCorrelationV1, type ManagedEnrollmentMachineMetadataV1 } from '@happier-dev/protocol/machines/enrollmentV1';
import { MachinePublishedMetadataV1Schema, DeploymentAppMachineBindingV1Schema, type DeploymentAppMachineBindingV1 } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { MachineAdminAccessV1Schema, type MachineAdminAccessV1 } from '@happier-dev/protocol/machines/adminAccessV1';

import { runRemoteTerminalEnrollment } from '@/auth/remoteTerminalEnrollment';
import { writeJsonStdout } from '@/cli/output/jsonEnvelope';
import { resolveCliHomeTarget } from '@/server/homeTarget';
import { applyResolvedServerSelectionNonFocusing } from '@/server/serverSelection';
import {
  adoptServerProfileHomeConnectionDescriptor,
  setServerProfileEndpointsById,
  upsertServerProfileByUrl,
  useServerProfile,
} from '@/server/serverProfiles';
import { addAbortSignal, type Readable } from 'node:stream';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

const MAX_HOME_TARGET_STDIN_BYTES = 64 * 1024;
const DEFAULT_REMOTE_ENROLLMENT_TIMEOUT_MS = 10 * 60_000;

type EnrollRemoteDeps = Readonly<{
  readStandaloneEnrollmentInput: typeof readStandaloneEnrollmentInputFromStdin;
  prepareHomeTarget: (input: HomeTargetInput) => Promise<Readonly<{ target: Awaited<ReturnType<typeof resolveCliHomeTarget>> }>>;
  runEnrollment: typeof runRemoteTerminalEnrollment;
  useHomeProfile: typeof useServerProfile;
  writeOutput: typeof writeJsonStdout;
  readManagedEnrollmentInput: typeof readManagedEnrollmentInputFromStdin;
}>;

async function readBoundedStdin(input: Readable = process.stdin, signal?: AbortSignal): Promise<string> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of signal ? addAbortSignal(signal, input) : input) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > MAX_HOME_TARGET_STDIN_BYTES) {
      throw new Error('Home target input exceeds the supported size.');
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readHomeTargetJson(input?: Readable, signal?: AbortSignal): Promise<unknown> {
  const rawInput = await readBoundedStdin(input, signal);
  try {
    return JSON.parse(rawInput);
  } catch {
    throw new Error('Home target input is not valid JSON.');
  }
}

export async function readHomeTargetInputFromStdin(input?: Readable, signal?: AbortSignal): Promise<HomeTargetInput> {
  return parseHomeTargetInput(await readHomeTargetJson(input, signal));
}

async function readStandaloneEnrollmentInputFromStdin(input?: Readable, signal?: AbortSignal): Promise<Readonly<{
  homeTarget: HomeTargetInput;
  initialAdminAccess?: MachineAdminAccessV1;
}>> {
  const value = await readHomeTargetJson(input, signal);
  // The legacy bare target remains valid. An older guest refuses the separate
  // envelope before requesting pairing instead of discarding the applied policy.
  if (!value || typeof value !== 'object' || !('homeTarget' in value)) {
    return { homeTarget: parseHomeTargetInput(value) };
  }
  if (!('initialAdminAccess' in value) || Object.keys(value).length !== 2) {
    throw new Error('Invalid standalone enrollment input.');
  }
  return { homeTarget: parseHomeTargetInput(value.homeTarget),
    initialAdminAccess: MachineAdminAccessV1Schema.parse(value.initialAdminAccess) };
}

export async function readManagedEnrollmentInputFromStdin(
  input?: Readable,
  mode?: 'hosted-pairing',
  signal?: AbortSignal,
): Promise<Readonly<{
  homeTarget: HomeTargetInput;
  managedEnrollment: MachineEnrollmentCorrelationV1;
  machineDisplayName?: string;
  initialMachineMetadata?: ManagedEnrollmentMachineMetadataV1;
  deploymentAppBinding?: DeploymentAppMachineBindingV1;
  bootstrapRegistration?: ManagedBootstrapRegistrationV1;
  hostedManagedPairing?: ReturnType<typeof HostedManagedPairingPreparationSchema.parse>;
}>> {
  const value = await readHomeTargetJson(input, signal);
  const fields = ['homeTarget', 'managedEnrollment', 'machineDisplayName', 'initialMachineMetadata',
    ...(mode === 'hosted-pairing' ? ['hostedManagedPairing'] : ['deploymentAppBinding', 'bootstrapRegistration'])];
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !fields.includes(key))) {
    throw new Error('Invalid managed enrollment input.');
  }
  const envelope = value as Record<string, unknown>;
  const hostedManagedPairing = mode === 'hosted-pairing'
    ? (await import('@happier-dev/cli-common/systemTasks')).HostedManagedPairingPreparationSchema.parse(envelope.hostedManagedPairing)
    : undefined;
  return {
    homeTarget: parseHomeTargetInput(envelope.homeTarget),
    ...(hostedManagedPairing ? { hostedManagedPairing } : {}),
    ...(envelope.bootstrapRegistration !== undefined ? { bootstrapRegistration: ManagedBootstrapRegistrationV1Schema.parse(envelope.bootstrapRegistration) } : {}),
    ...(envelope.deploymentAppBinding !== undefined ? { deploymentAppBinding: DeploymentAppMachineBindingV1Schema.parse(envelope.deploymentAppBinding) } : {}),
    managedEnrollment: MachineEnrollmentCorrelationV1Schema.parse(envelope.managedEnrollment),
    ...(envelope.initialMachineMetadata !== undefined ? { initialMachineMetadata: ManagedEnrollmentMachineMetadataV1Schema.parse(envelope.initialMachineMetadata) } : {}),
    ...(envelope.machineDisplayName !== undefined ? {
      machineDisplayName: MachinePublishedMetadataV1Schema.shape.displayName.parse(envelope.machineDisplayName),
    } : {}),
  };
}

function parseTimeoutMs(args: readonly string[]): number {
  const index = args.indexOf('--wait-timeout-ms');
  if (index < 0) return DEFAULT_REMOTE_ENROLLMENT_TIMEOUT_MS;
  const value = Number(args[index + 1]);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error('Invalid --wait-timeout-ms value.');
  }
  return value;
}

async function resolveTransferableRemoteEnrollmentInput(input: HomeTargetInput) {
  if (input.kind === 'saved_profile') {
    throw new Error('Remote enrollment input must contain a transferable Home descriptor or HTTPS URL.');
  }
  // Use the same transfer decision for stdin URL inputs and controller-produced profiles.
  return createTransferableHomeTargetInput(await resolveCliHomeTarget(input));
}

export async function prepareRemoteEnrollmentHomeTarget(input: HomeTargetInput): Promise<Readonly<{
  profileId: string;
  target: Awaited<ReturnType<typeof resolveCliHomeTarget>>;
}>> {
  input = await resolveTransferableRemoteEnrollmentInput(input);
  const guestTarget = await resolveCliHomeTarget(input);
  const adopted = input.kind === 'descriptor'
    ? await adoptServerProfileHomeConnectionDescriptor({
        descriptor: input.descriptor,
        suggestedName: input.descriptor.homeServerIdentityId,
        observation: 'exact',
        use: false,
      })
    : { profile: await upsertServerProfileByUrl({
        name: new URL(input.url).hostname,
        serverUrl: input.url,
        ...(input.localUrl ? { localServerUrl: input.localUrl } : {}),
        webappUrl: input.webappUrl ?? new URL(input.url).origin,
        use: false,
      }) };
  const saved = adopted.profile;
  // Only a current enrollment can replace a route retained from a previous controller.
  const profile = 'outcome' in adopted && adopted.outcome === 'stale'
    ? saved
    : await setServerProfileEndpointsById({ id: saved.id,
        serverUrl: saved.serverUrl, localServerUrl: guestTarget.applicationUrl,
        webappUrl: saved.webappUrl, use: false });
  const target = await resolveCliHomeTarget({ kind: 'saved_profile', profileRef: profile.id });
  await applyResolvedServerSelectionNonFocusing({
    homeTarget: target,
    serverUrl: profile.serverUrl,
    localServerUrl: profile.localServerUrl ?? null,
    webappUrl: profile.webappUrl,
    activeServerId: profile.id,
    application: { kind: 'useServerProfile', selector: profile.id },
  });
  return { profileId: profile.id, target };
}

/** Internal SSH automation command; buffered native IO uses normal request/wait. */
export async function handleAuthEnrollRemote(
  args: string[],
  parentSignal?: AbortSignal,
  dependencies: Partial<EnrollRemoteDeps> = {},
): Promise<void> {
  if (!args.includes('--json-lines') || !args.includes('--home-target-stdin')) {
    throw new Error('auth enroll-remote requires --json-lines --home-target-stdin.');
  }
  const allowed = new Set(['--json-lines', '--home-target-stdin', '--wait-timeout-ms', '--managed-enrollment-stdin']);
  const timeoutIndex = args.indexOf('--wait-timeout-ms');
  const unexpected = args.filter((arg, index) => {
    if (index === timeoutIndex + 1) return false;
    return !allowed.has(arg);
  });
  if (unexpected.length > 0) {
    throw new Error(`Unknown auth enroll-remote arguments. Run \`${readCliToolName()} auth help\` for supported flags.`);
  }
  const timeoutMs = parseTimeoutMs(args);
  const deps: EnrollRemoteDeps = {
    readStandaloneEnrollmentInput: readStandaloneEnrollmentInputFromStdin,
    prepareHomeTarget: async input => input.kind === 'https_url'
      ? { target: await resolveCliHomeTarget(await resolveTransferableRemoteEnrollmentInput(input)) }
      : await prepareRemoteEnrollmentHomeTarget(input),
    runEnrollment: runRemoteTerminalEnrollment,
    useHomeProfile: useServerProfile,
    writeOutput: writeJsonStdout,
    readManagedEnrollmentInput: readManagedEnrollmentInputFromStdin,
    ...dependencies,
  };
  const controller = new AbortController();
  const signal = parentSignal
    ? AbortSignal.any([parentSignal, controller.signal])
    : controller.signal;
  const onSignal = () => controller.abort();
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    signal.throwIfAborted();
    const { homeTarget, ...enrollment } = args.includes('--managed-enrollment-stdin')
      ? await deps.readManagedEnrollmentInput(undefined, undefined, signal)
      : await deps.readStandaloneEnrollmentInput(undefined, signal);
    signal.throwIfAborted();
    const prepared = await deps.prepareHomeTarget(homeTarget);
    signal.throwIfAborted();
    const result = await deps.runEnrollment({
      target: prepared.target,
      signal,
      timeoutMs,
      ...enrollment,
      onPairingRequest: async (request) => {
        await deps.writeOutput({
          kind: 'remote_home_enrollment_pairing_request',
          protocolVersion: 1,
          ...request,
        });
      },
    });
    signal.throwIfAborted();
    await deps.useHomeProfile(result.remoteProfileId);
    signal.throwIfAborted();
    await deps.writeOutput({
      kind: 'remote_home_enrollment_result',
      protocolVersion: 1,
      ...result,
    });
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
  }
}
