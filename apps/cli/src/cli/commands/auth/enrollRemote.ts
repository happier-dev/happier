import {
  parseHomeTargetInput,
  createTransferableHomeTargetInput,
  type HomeTargetInput,
} from '@happier-dev/cli-common/homeTarget';
import { MachineEnrollmentCorrelationV1Schema, ManagedEnrollmentMachineMetadataV1Schema, ManagedRestrictedEnrollmentRegistrationV1Schema, type ManagedRestrictedEnrollmentRegistrationV1, type MachineEnrollmentCorrelationV1, type ManagedEnrollmentMachineMetadataV1 } from '@happier-dev/protocol/machines/enrollmentV1';
import { MachinePublishedMetadataV1Schema, DeploymentAppMachineBindingV1Schema, type DeploymentAppMachineBindingV1 } from '@happier-dev/protocol/machines/machinePublishedContentV1';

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
import type { Readable } from 'node:stream';

const MAX_HOME_TARGET_STDIN_BYTES = 64 * 1024;
const DEFAULT_REMOTE_ENROLLMENT_TIMEOUT_MS = 10 * 60_000;

type EnrollRemoteDeps = Readonly<{
  readHomeTargetInput: () => Promise<HomeTargetInput>;
  prepareHomeTarget: (input: HomeTargetInput) => Promise<Readonly<{ target: Awaited<ReturnType<typeof resolveCliHomeTarget>> }>>;
  runEnrollment: typeof runRemoteTerminalEnrollment;
  useHomeProfile: typeof useServerProfile;
  writeOutput: typeof writeJsonStdout;
  readManagedEnrollmentInput: typeof readManagedEnrollmentInputFromStdin;
}>;

async function readBoundedStdin(input: Readable = process.stdin): Promise<string> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of input) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > MAX_HOME_TARGET_STDIN_BYTES) {
      throw new Error('Home target input exceeds the supported size.');
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function readHomeTargetInputFromStdin(input?: Readable): Promise<HomeTargetInput> {
  const rawInput = await readBoundedStdin(input);
  let parsedInput: unknown;
  try {
    parsedInput = JSON.parse(rawInput);
  } catch {
    throw new Error('Home target input is not valid JSON.');
  }
  return parseHomeTargetInput(parsedInput);
}

export async function readManagedEnrollmentInputFromStdin(input?: Readable): Promise<Readonly<{
  homeTarget: HomeTargetInput;
  managedEnrollment: MachineEnrollmentCorrelationV1;
  machineDisplayName?: string;
  initialMachineMetadata?: ManagedEnrollmentMachineMetadataV1;
  deploymentAppBinding?: DeploymentAppMachineBindingV1;
  bootstrapRegistration?: ManagedRestrictedEnrollmentRegistrationV1;
}>> {
  const value: unknown = JSON.parse(await readBoundedStdin(input));
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some((key) => key !== 'homeTarget' && key !== 'managedEnrollment' && key !== 'machineDisplayName' && key !== 'initialMachineMetadata' && key !== 'deploymentAppBinding' && key !== 'bootstrapRegistration')) {
    throw new Error('Invalid managed enrollment input.');
  }
  const envelope = value as Record<string, unknown>;
  return {
    homeTarget: parseHomeTargetInput(envelope.homeTarget),
    ...(envelope.bootstrapRegistration !== undefined ? { bootstrapRegistration: ManagedRestrictedEnrollmentRegistrationV1Schema.parse(envelope.bootstrapRegistration) } : {}),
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
    ? (await adoptServerProfileHomeConnectionDescriptor({
        descriptor: input.descriptor,
        suggestedName: input.descriptor.homeServerIdentityId,
        observation: 'exact',
        use: false,
      })).profile
    : await upsertServerProfileByUrl({
        name: new URL(input.url).hostname,
        serverUrl: input.url,
        ...(input.localUrl ? { localServerUrl: input.localUrl } : {}),
        webappUrl: input.webappUrl ?? new URL(input.url).origin,
        use: false,
      });
  // Explicitly replace a route retained from a previous controller-local enrollment.
  const profile = await setServerProfileEndpointsById({ id: adopted.id,
    serverUrl: adopted.serverUrl, localServerUrl: guestTarget.applicationUrl,
    webappUrl: adopted.webappUrl, use: false });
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
    throw new Error('Unknown auth enroll-remote arguments. Run `happier auth help` for supported flags.');
  }
  const timeoutMs = parseTimeoutMs(args);
  const deps: EnrollRemoteDeps = {
    readHomeTargetInput: readHomeTargetInputFromStdin,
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
    const managed = args.includes('--managed-enrollment-stdin') ? await deps.readManagedEnrollmentInput() : undefined;
    const input = managed?.homeTarget ?? await deps.readHomeTargetInput();
    signal.throwIfAborted();
    const prepared = await deps.prepareHomeTarget(input);
    signal.throwIfAborted();
    const result = await deps.runEnrollment({
      target: prepared.target,
      signal,
      timeoutMs,
      ...(managed ? { managedEnrollment: managed.managedEnrollment, machineDisplayName: managed.machineDisplayName, initialMachineMetadata: managed.initialMachineMetadata, deploymentAppBinding: managed.deploymentAppBinding, bootstrapRegistration: managed.bootstrapRegistration } : {}),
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
