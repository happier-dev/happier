import { z } from 'zod/mini';
import type { MachineResourcesPolicyGetResultV1 } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';

import { claimDaemonForegroundAgentRuntime, commitDaemonForegroundBirth } from '@/daemon/controlClient';
import {
  HAPPIER_FOREGROUND_AGENT_RUNTIME_ADMISSION_FILE_ENV_KEY,
  ForegroundAgentRuntimeClaimRequestV1Schema,
  ForegroundAgentRuntimeClaimResponseV1Schema,
  ForegroundPendingBirthRequestV1Schema,
  type BirthPending,
  type BirthResult,
  type ForegroundAgentRuntimeClaimRequestV1,
  type ForegroundAgentRuntimeClaimResponseV1,
  type ForegroundPendingBirthRequestV1,
} from '@/daemon/agentRuntime/foregroundAdmissionContract';
import { readPrivateBearerFile } from '@/daemon/privateBearerFile';
import type { AgentRuntimeDaemonServiceAuthorityExpectedInput } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import {
  AgentRuntimeDaemonSessionDescriptorV1Schema,
} from './agentRuntimeRunnerProtocol';

const ForegroundAdmissionHandoffSchema = z.strictObject({
  v: z.literal(1),
  capability: z.string().check(z.minLength(1), z.maxLength(4_096)),
  descriptor: AgentRuntimeDaemonSessionDescriptorV1Schema,
});

async function readAdmissionHandoff(path: string) {
  return ForegroundAdmissionHandoffSchema.parse(
    JSON.parse(await readPrivateBearerFile(path)),
  );
}

export type ForegroundServiceJoinResult =
  | Readonly<{ status: 'joined'; authority: AgentRuntimeDaemonServiceAuthorityExpectedInput }>
  | Readonly<{ status: 'service_takeover_failed'; code?: string }>
  | Readonly<{ status: 'ended' }>;

export type ForegroundInvocationOwner = Readonly<{
  machineResourcesPolicy: MachineResourcesPolicyGetResultV1;
  onAgentOpened?: () => void;
  waitForJoinedAuthority?(signal: AbortSignal): Promise<ForegroundServiceJoinResult>;
  claimEnvironment(request: ForegroundAgentRuntimeClaimRequestV1): Promise<ForegroundAgentRuntimeClaimResponseV1>;
  commitPendingBirth(request: ForegroundPendingBirthRequestV1, signal?: AbortSignal): Promise<BirthResult | null>;
  reportSessionToDaemonIfRunning: typeof import('@/agent/runtime/startupSideEffects').reportSessionToDaemonIfRunning;
}>;

export async function commitPendingBirth(
  admission: BirthPending['capability'] & { readonly owner?: ForegroundInvocationOwner },
  signal: AbortSignal,
  waitForHome?: true,
): Promise<BirthResult> {
  signal.throwIfAborted();
  const handoff = await readAdmissionHandoff(admission.admissionFilePath);
  const request: ForegroundPendingBirthRequestV1 = {
    attemptId: admission.attemptId,
    capability: handoff.capability,
    ...(waitForHome ? { waitForHome } : {}),
  };
  signal.throwIfAborted();
  if (!admission.owner) return await commitDaemonForegroundBirth(request, { signal });
  const result = await admission.owner.commitPendingBirth(ForegroundPendingBirthRequestV1Schema.parse(request), signal);
  signal.throwIfAborted();
  return result ?? {
    kind: 'refused',
    error: {
      kind: 'launch_error',
      code: 'daemon_unavailable',
      message: 'The start ended before your Home confirmed it.',
    },
  };
}

export async function claimDaemonForegroundAgentRuntimeEnvironment(
  params: Readonly<{
    env: NodeJS.ProcessEnv;
    provisionalSessionId: string;
    canonicalSessionId: string;
    attemptId: string;
    foregroundPid: number;
    foregroundSatisfiedProfileSecretRequirementNames: readonly string[];
    nativeHomeSourceEnvironmentValue?: string | null;
    signal?: AbortSignal;
    owner?: ForegroundInvocationOwner;
  }>,
) {
  const admissionFilePath =
    params.env[
      HAPPIER_FOREGROUND_AGENT_RUNTIME_ADMISSION_FILE_ENV_KEY
    ]?.trim() ?? '';
  if (!admissionFilePath) {
    throw new Error('Foreground Agent runtime admission capability is missing');
  }
  const handoff = await readAdmissionHandoff(admissionFilePath);
  const request: ForegroundAgentRuntimeClaimRequestV1 = {
    v: 1,
    attemptId: params.attemptId,
    provisionalSessionId: params.provisionalSessionId,
    canonicalSessionId: params.canonicalSessionId,
    foregroundPid: params.foregroundPid,
    pluginId: handoff.descriptor.pluginId,
    agentId: handoff.descriptor.agentId,
    occurrenceId: handoff.descriptor.occurrenceId,
    sourceCustody: handoff.descriptor.sourceCustody,
    capability: handoff.capability,
    foregroundSatisfiedProfileSecretRequirementNames:
      [...params.foregroundSatisfiedProfileSecretRequirementNames],
    ...(params.nativeHomeSourceEnvironmentValue === undefined
      ? {}
      : {
          nativeHomeSourceEnvironmentValue:
            params.nativeHomeSourceEnvironmentValue,
        }),
  };
  params.signal?.throwIfAborted();
  const result = params.owner
    ? await params.owner.claimEnvironment(ForegroundAgentRuntimeClaimRequestV1Schema.parse(request))
    : await claimDaemonForegroundAgentRuntime(request, params.signal ? { signal: params.signal } : {});
  params.signal?.throwIfAborted();
  return ForegroundAgentRuntimeClaimResponseV1Schema.parse(result);
}
