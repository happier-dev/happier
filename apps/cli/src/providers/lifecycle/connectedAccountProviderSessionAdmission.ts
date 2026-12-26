import { z } from 'zod/mini';
import { asProtocolZod } from '@happier-dev/protocol/plugins/actions/internalProtocolZodAdapter';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import { ProviderWireProtocolSchema } from '@happier-dev/protocol/providers/capabilities/v1';
import { ProviderCredentialTransportV1Schema } from '@happier-dev/protocol/providers/credentials/v1';
import { QualifiedConnectedAccountPurposeBindingV1Schema } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import { QualifiedConnectedAccountRefSchema } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { DaemonProviderModelProjectionGroupV1Schema } from '@happier-dev/protocol/rpc/providers';
import { ConnectedAccountSessionModelRefV2Schema } from '@happier-dev/protocol/providers/selection/v2';
import { ProviderModelDescriptorV1Schema } from '@happier-dev/protocol/models/descriptor';

/** Private Session continuity facts. The live account and its credential are resolved by the source owner. */
export const ConnectedAccountProviderSessionAdmissionV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  binding: QualifiedConnectedAccountPurposeBindingV1Schema,
  selection: ConnectedAccountSessionModelRefV2Schema,
  accountAtAdmission: asProtocolZod(QualifiedConnectedAccountRefSchema),
  model: ProviderModelDescriptorV1Schema,
  protocol: ProviderWireProtocolSchema,
  credentialTransport: ProviderCredentialTransportV1Schema,
  compatibilityFingerprint: z.string().check(z.minLength(1), z.maxLength(256)),
  modelCatalogs: DaemonProviderModelProjectionGroupV1Schema.shape.managedSourceModelCatalogs,
}));

export type ConnectedAccountProviderSessionAdmissionV1 = z.infer<typeof ConnectedAccountProviderSessionAdmissionV1Schema>;
