import { z } from 'zod/mini';

import { claimDaemonForegroundAgentRuntime, commitDaemonForegroundBirth } from '@/daemon/controlClient';
import {
  HAPPIER_FOREGROUND_AGENT_RUNTIME_ADMISSION_FILE_ENV_KEY,
  ForegroundAgentRuntimeClaimResponseV1Schema,
  type BirthPending,
  type BirthResult,
} from '@/daemon/agentRuntime/foregroundAdmissionContract';
import { readPrivateBearerFile } from '@/daemon/privateBearerFile';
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

export async function commitPendingBirth(
  admission: BirthPending['capability'],
  signal: AbortSignal,
  waitForHome?: true,
): Promise<BirthResult> {
  signal.throwIfAborted();
  const handoff = await readAdmissionHandoff(admission.admissionFilePath);
  return await commitDaemonForegroundBirth({
    attemptId: admission.attemptId,
    capability: handoff.capability,
    ...(waitForHome ? { waitForHome } : {}),
  }, { signal });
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
  return ForegroundAgentRuntimeClaimResponseV1Schema.parse(
    await claimDaemonForegroundAgentRuntime({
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
    }, {
      ...(params.signal ? { signal: params.signal } : {}),
    }),
  );
}
