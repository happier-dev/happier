import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { IrohEndpointIdV1Schema } from '../connectivity/iroh/endpointDescriptorV1.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { MachineInstallationStatementSignatureSchema } from '../machines/identity/installationKeySchemas.js';
import { ProviderWireProtocolSchema } from '../providers/capabilities/v1.js';
import { ProviderAgentTargetKeySchema, ProviderModelIdSchema } from '../providers/ids.js';
import { RunnerResourceIdSchema, RunnerSha256CommitmentSchema } from './activation.js';

export const RunnerBrokerReadinessFactsV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  kind: z.literal('provider_broker_readiness'),
  homeServerIdentityId: RunnerResourceIdSchema,
  activationId: z.string().check(z.uuid()),
  launchManifestCommitment: RunnerSha256CommitmentSchema,
  resourceId: RunnerResourceIdSchema,
  agentTargetKey: ProviderAgentTargetKeySchema,
  modelId: ProviderModelIdSchema,
  protocol: ProviderWireProtocolSchema,
  initiator: z.strictObject({
    installationId: RunnerResourceIdSchema,
    endpointId: IrohEndpointIdV1Schema,
  }),
  target: z.strictObject({
    machineId: RunnerResourceIdSchema,
    endpointId: IrohEndpointIdV1Schema,
  }),
}));
export type RunnerBrokerReadinessFactsV1 = z.infer<typeof RunnerBrokerReadinessFactsV1Schema>;

export const RunnerBrokerReadinessRequestV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(RunnerBrokerReadinessFactsV1Schema, {
  installationSignature: MachineInstallationStatementSignatureSchema,
})));
export type RunnerBrokerReadinessRequestV1 = z.infer<typeof RunnerBrokerReadinessRequestV1Schema>;

export const IrohRunnerBrokerReadinessHandshakeV1Schema = RunnerBrokerReadinessRequestV1Schema;
export type IrohRunnerBrokerReadinessHandshakeV1 = RunnerBrokerReadinessRequestV1;

export function readRunnerBrokerReadinessFactsV1(request: RunnerBrokerReadinessRequestV1): RunnerBrokerReadinessFactsV1 {
  return {
    v: request.v,
    kind: request.kind,
    homeServerIdentityId: request.homeServerIdentityId,
    activationId: request.activationId,
    launchManifestCommitment: request.launchManifestCommitment,
    resourceId: request.resourceId,
    agentTargetKey: request.agentTargetKey,
    modelId: request.modelId,
    protocol: request.protocol,
    initiator: request.initiator,
    target: request.target,
  };
}

export function createRunnerBrokerReadinessSigningInputV1(facts: RunnerBrokerReadinessFactsV1): string {
  const request = RunnerBrokerReadinessRequestV1Schema.safeParse(facts);
  const value = request.success ? readRunnerBrokerReadinessFactsV1(request.data) : facts;
  return `happier.provider-broker.readiness-request.v1\n${createCanonicalJsonSigningInput(
    RunnerBrokerReadinessFactsV1Schema.parse(value),
  )}`;
}
