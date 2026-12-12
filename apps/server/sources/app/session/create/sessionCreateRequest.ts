import { ExternalSessionSourceDatesV1Schema } from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import { asServerProtocolZod } from '@/app/api/utils/protocolComposableZodAdapter';
import { UsageSessionTimingV1Schema } from '@happier-dev/protocol/usage/usageWorkEvidence';
import { z } from 'zod/mini';
import { SessionRecordAssociationKeyV1Schema } from '@happier-dev/protocol/sessions/listing/recordHistory';
import { SessionIdSchema } from '@happier-dev/protocol/sessions/idsV1';
import { SessionOrganizationPlacementV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionOwnerMetadataEnvelopeV1Schema, SessionDisplayProjectionV1Schema, SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { SessionInitialAccessMaterializedV1Schema } from '@happier-dev/protocol/sessions/access/sessionInitialAccessDraftV1';
import { SessionInitialTriggerAdmissionV1Schema } from '@happier-dev/protocol/sessions/creation/sessionInitialTriggerAdmissionV1';
import { SessionCreateOriginFieldsV1Schema, refineSessionCreateOriginFieldsV1 } from '@happier-dev/protocol/sessions/creation/sessionCreateOriginV1';
import { SessionManagerV1Schema } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { SessionTeamCredentialBindingIntentsV1Schema } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { SessionActionChildCreationProofV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { ContentPublicKeyFingerprintSchema } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { SessionManagedCreationV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';

/** An installed controller can attest that this birth reuses an existing workspace. */
export const SessionManagedCreationRequestSchema = z.extend(SessionManagedCreationV1Schema, {
    inPlace: z.optional(z.literal(true)),
});

/** The ordinary birth route and signed effect admission consume one exact body contract. */
export const SessionCreateRequestSchema = z.union([z.strictObject({
    tag: z.string(),
    usageTimingV1: z.optional(UsageSessionTimingV1Schema),
    metadata: z.string(),
    agentState: z.nullish(z.string()),
    dataEncryptionKey: z.nullish(z.string()),
    encryptionMode: z.optional(z.enum(['e2ee', 'plain'])),
    currentStorageState: z.optional(z.literal('machine_only')),
}), z.strictObject({
    tag: z.string(),
    usageTimingV1: z.optional(UsageSessionTimingV1Schema),
    metadataLayoutVersion: z.literal(SESSION_METADATA_LAYOUT_VERSION_V1),
    recordAssociationKey: z.optional(SessionRecordAssociationKeyV1Schema),
    sharedMetadata: z.strictObject({ ciphertext: z.string().check(z.minLength(1)) }),
    ownerMetadata: SessionOwnerMetadataEnvelopeV1Schema,
    displayProjectionV1: z.optional(z.nullable(SessionDisplayProjectionV1Schema)),
    agentState: z.nullish(z.string()),
    dataEncryptionKey: z.nullish(z.string()),
    encryptionMode: z.optional(z.enum(['e2ee', 'plain'])),
    currentStorageState: z.optional(z.literal('machine_only')),
    externalSourceDates: z.optional(asServerProtocolZod(ExternalSessionSourceDatesV1Schema)),
    organizationPlacement: z.optional(SessionOrganizationPlacementV1Schema),
    initialAccess: z.optional(SessionInitialAccessMaterializedV1Schema),
    initialTriggers: z.optional(z.array(SessionInitialTriggerAdmissionV1Schema)),
    preparedFinalSessionId: z.optional(asServerProtocolZod(SessionIdSchema)),
    managedCreation: z.optional(SessionManagedCreationRequestSchema),
    ownerRecipientContentPublicKeyFingerprint: z.optional(asServerProtocolZod(ContentPublicKeyFingerprintSchema)),
    primaryTeamId: z.optional(z.nullable(z.string().check(z.minLength(1)))),
    teamCredentialBindings: z.optional(SessionTeamCredentialBindingIntentsV1Schema),
    manager: z.optional(SessionManagerV1Schema),
    creationAuthorizationProof: z.optional(SessionActionChildCreationProofV1Schema),
    ...SessionCreateOriginFieldsV1Schema.shape,
}).check(z.superRefine(refineSessionCreateOriginFieldsV1))]);
