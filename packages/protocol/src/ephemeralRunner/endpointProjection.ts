import { z } from '../zodRuntimePolicy.js';

import { RunnerResourceIdSchema, RunnerSha256CommitmentSchema } from './activation.js';
import { RunnerActivationProjectionV1Schema } from './projection.js';
import { RunnerBrokerReadinessProjectionV1Schema } from '../teams/credentials/readinessV1.js';
import { MachineInstallationStatementSignatureSchema } from '../machines/identity/installationKeySchemas.js';

export const RunnerEndpointProjectionProofPayloadV1Schema = z.strictObject({
  v: z.literal(1),
  purpose: z.literal('happier.ephemeral-session-runner.endpoint-projection'),
  activationId: z.string().check(z.uuid()),
  sessionId: RunnerResourceIdSchema,
  machineId: RunnerResourceIdSchema,
  launchManifestCommitment: z.nullable(RunnerSha256CommitmentSchema),
  creatorTokenEpoch: z.number().check(z.int(), z.nonnegative(), z.int()),
});

export const RunnerEndpointProjectionRequestV1Schema = z.strictObject({
  payload: RunnerEndpointProjectionProofPayloadV1Schema,
  installationSignature: MachineInstallationStatementSignatureSchema,
});
export type RunnerEndpointProjectionRequestV1 = z.infer<typeof RunnerEndpointProjectionRequestV1Schema>;

export const RunnerEndpointProjectionResponseV1Schema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('pending'),
    activation: RunnerActivationProjectionV1Schema,
    brokerReadiness: z.nullable(RunnerBrokerReadinessProjectionV1Schema),
  }),
  z.strictObject({
    status: z.literal('materialized'),
    activation: RunnerActivationProjectionV1Schema,
    runtimeToken: z.string().check(z.minLength(1), z.maxLength(16 * 1024)),
    sealedBootstrap: z.string().check(z.minLength(1), z.maxLength(1024 * 1024)),
  }),
  z.strictObject({
    status: z.literal('unavailable'),
    reason: z.enum(['activation_closed', 'activation_expired', 'creator_unavailable', 'recipient_mismatch', 'not_materialized']),
  }),
  z.strictObject({ status: z.literal('conflict'), reason: z.enum(['proof_mismatch', 'installation_mismatch', 'manifest_mismatch']) }),
]);
export type RunnerEndpointProjectionResponseV1 = z.infer<typeof RunnerEndpointProjectionResponseV1Schema>;

export const RunnerEndpointDeclineResponseV1Schema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('declined') }),
  z.strictObject({
    status: z.literal('unavailable'),
    reason: z.enum(['activation_closed', 'activation_expired', 'creator_unavailable', 'recipient_mismatch', 'already_materialized']),
  }),
  z.strictObject({ status: z.literal('conflict'), reason: z.literal('proof_mismatch') }),
]);
export type RunnerEndpointDeclineResponseV1 = z.infer<typeof RunnerEndpointDeclineResponseV1Schema>;
