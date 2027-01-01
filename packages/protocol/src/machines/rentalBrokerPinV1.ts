import { AccountPqEnrollmentBindingV1Schema } from '../crypto/accountPqEnrollmentSchemasV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

const id = () => z.string().check(z.minLength(1));

export const RentalBrokerPinV1Schema = lazyZodSchema(() => z.strictObject({
  brokerId: id(), receiptPublicKey: AccountPqEnrollmentBindingV1Schema.shape.mlDsa65Pk,
}));
export const InstalledRentalBrokerPinV1Schema = lazyZodSchema(() => z.strictObject({
  ...RentalBrokerPinV1Schema.shape, homeId: id(), managedId: id(), machineId: id(), installationId: id(),
}));
export type InstalledRentalBrokerPinV1 = z.infer<typeof InstalledRentalBrokerPinV1Schema>;
