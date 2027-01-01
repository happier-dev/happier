import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { MachineInstallationStatementSignatureSchema } from '../machines/identity/installationKeySchemas.js';
import { RunnerSha256CommitmentSchema } from './activation.js';
import { RunnerClaimPayloadV1Schema } from './endpoint.js';

export const RunnerConsentPayloadV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  purpose: z.literal('happier.ephemeral-session-runner.consent'),
  allow: z.literal(true),
  claim: RunnerClaimPayloadV1Schema,
  launchManifestCommitment: RunnerSha256CommitmentSchema,
}));
export type RunnerConsentPayloadV1 = z.infer<typeof RunnerConsentPayloadV1Schema>;

export const RunnerConsentV1Schema = lazyZodSchema(() => z.strictObject({
  payload: RunnerConsentPayloadV1Schema,
  installationSignature: MachineInstallationStatementSignatureSchema,
}));
export type RunnerConsentV1 = z.infer<typeof RunnerConsentV1Schema>;
