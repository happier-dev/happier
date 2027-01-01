import { z } from '../zodRuntimePolicy.js';

import { RunnerResourceIdSchema } from './activation.js';
import { RunnerActivationProgressPhaseV1Schema } from './progress.js';
import { MachineInstallationStatementSignatureSchema } from '../machines/identity/installationKeySchemas.js';

export const RunnerActivationProgressPayloadV1Schema = z.strictObject({
  v: z.literal(1),
  purpose: z.literal('happier.ephemeral-session-runner.activation-progress'),
  activationId: z.string().check(z.uuid()),
  sessionId: RunnerResourceIdSchema,
  machineId: RunnerResourceIdSchema,
  creatorTokenEpoch: z.number().check(z.int(), z.nonnegative(), z.int()),
  phase: RunnerActivationProgressPhaseV1Schema,
});

export const RunnerActivationProgressUpdateV1Schema = z.strictObject({
  payload: RunnerActivationProgressPayloadV1Schema,
  installationSignature: MachineInstallationStatementSignatureSchema,
});
export type RunnerActivationProgressUpdateV1 = z.infer<typeof RunnerActivationProgressUpdateV1Schema>;
