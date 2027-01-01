import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { AgentExecutionTargetV1Schema } from '../agents/executionTargetV1.js';
import { RunnerClaimPayloadV1Schema } from './endpoint.js';
import { RunnerResourceIdSchema, RunnerSha256CommitmentSchema } from './activation.js';
import { MachineInstallationStatementSignatureSchema } from '../machines/identity/installationKeySchemas.js';
import { RunnerCredentialSelectionBindingV1Schema } from './review.js';
import { RunnerBrokerReadinessRequestV1Schema } from './brokerReadinessRequestV1.js';

export const RunnerManagedAgentInstallationV1Schema = lazyZodSchema(() => z.strictObject({
  agentTarget: AgentExecutionTargetV1Schema,
  // Canonical Agent runtime descriptor, not an installer-issued attestation.
  agentRuntimeId: RunnerResourceIdSchema,
  executablePath: z.string().check(z.minLength(1), z.maxLength(16 * 1024)),
  authoritativeVersion: z.nullable(z.string().check(z.minLength(1), z.maxLength(512))),
}));

export const RunnerReadinessPayloadV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  purpose: z.literal('happier.ephemeral-session-runner.readiness'),
  claim: RunnerClaimPayloadV1Schema,
  launchManifestCommitment: RunnerSha256CommitmentSchema,
  installation: RunnerManagedAgentInstallationV1Schema,
  credentialSelectionBinding: RunnerCredentialSelectionBindingV1Schema,
  brokerReadinessRequest: RunnerBrokerReadinessRequestV1Schema,
}));
export type RunnerReadinessPayloadV1 = z.infer<typeof RunnerReadinessPayloadV1Schema>;

export const RunnerReadinessV1Schema = lazyZodSchema(() => z.strictObject({
  payload: RunnerReadinessPayloadV1Schema,
  installationSignature: MachineInstallationStatementSignatureSchema,
}));
export type RunnerReadinessV1 = z.infer<typeof RunnerReadinessV1Schema>;
