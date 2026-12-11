import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';

const id = lazyZodSchema(() => z.string().check(z.minLength(1)));

/** Stable service identity, independent of actor, release and Deployment receipt. */
export const MachineDeploymentServiceIdentityV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('deployment'),
  machineId: id,
  environmentId: id,
  environmentInstanceId: id,
  composeService: id,
  serviceId: id,
}).check(z.superRefine((identity, ctx) => {
  if (identity.serviceId !== `${identity.environmentInstanceId}/${identity.composeService}`) {
    ctx.addIssue({ code: 'custom', path: ['serviceId'], message: 'Service id must match its admitted Environment instance and Compose service.' });
  }
})));
export type MachineDeploymentServiceIdentityV1 = z.infer<typeof MachineDeploymentServiceIdentityV1Schema>;

/** An exact service declaration of a Machine recipe or access provider. */
export const MachineInfrastructureServiceIdentityV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('infrastructure'), machineId: id, serviceId: id, declarationRevision: id,
}));
export type MachineInfrastructureServiceIdentityV1 = z.infer<typeof MachineInfrastructureServiceIdentityV1Schema>;

/** Identity comes from the admitted Machine-service list/detail row. */
export const MachineServiceIdentityV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  MachineDeploymentServiceIdentityV1Schema,
  MachineInfrastructureServiceIdentityV1Schema,
  z.strictObject({ kind: z.literal('adopted'), machineId: id, serviceId: id, watchId: id, watchRevision: id }),
]));
export type MachineServiceIdentityV1 = z.infer<typeof MachineServiceIdentityV1Schema>;

/** C1 owns occurrence encoding; this owner supplies only the canonical service tuple. */
export function machineServiceIdentityTupleV1(identity: MachineServiceIdentityV1): readonly string[] {
  if (identity.kind === 'adopted') return [identity.kind, identity.machineId, identity.serviceId, identity.watchId];
  if (identity.kind === 'infrastructure') return [identity.kind, identity.machineId, identity.serviceId];
  return [identity.kind, identity.machineId, identity.environmentId, identity.environmentInstanceId, identity.composeService, identity.serviceId];
}
