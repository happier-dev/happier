import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { readCanonicalPaddedBase64DecodedLength } from '../crypto/base64.js';
import { ENCRYPTED_DATA_KEY_V1_BYTES } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { PromptBundleActionEntryV1Schema } from '../prompts/library/promptBundleShapeV1.js';
import { StartProjectV1Schema } from '../projects/projectAccountRowsV1.js';
import { SessionRequesterBootstrapCredentialsV1Schema } from '../sessions/creation/sessionRequesterBootstrapSchemasV1.js';
import { SkillSourceFolderNameV1Schema } from '../prompts/library/skills/skillLibraryItemV1.js';
import { ConnectedServiceCredentialRevisionV1Schema } from '../connect/connectedServiceSchemas.js';
import { QualifiedConnectedAccountCredentialPayloadV1Schema } from '../connect/qualifiedConnectedAccountContentEnvelope.js';
import { TeamCredentialDirectConnectedAccountConfigurationV1Schema, TeamCredentialDirectMaterialPayloadV1Schema } from '../teams/credentials/directMaterialV1.js';
import { RetainedCrewRunStartsV1Schema } from '../sessions/crews/crewRowStartAvailabilityV1.js';
import { BrokerRentalSessionSignInPacketV1Schema } from '../broker/brokerRentalReceiptV1.js';
import { RunOwnAgentV1Schema } from '../sessions/creation/restrictedStartAgentV1.js';

/** One chosen Skill of the requester's own library, copied for one Session: its files and nothing else about it. */
export const StartSkillV1Schema = lazyZodSchema(() => z.strictObject({
    skillId: z.string().check(z.minLength(1)),
    sourceFolderName: z.optional(SkillSourceFolderNameV1Schema),
    files: z.array(PromptBundleActionEntryV1Schema).check(z.minLength(1)),
}));
export type StartSkillV1 = Readonly<z.infer<typeof StartSkillV1Schema>>;

export const ConnectedServiceSessionGrantContentV1Schema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('connectedService'),
    authenticationModeId: z.string().check(z.minLength(1), z.maxLength(256)),
    /** The Account credential revision this content was read from. */
    credentialRevision: ConnectedServiceCredentialRevisionV1Schema,
    payload: QualifiedConnectedAccountCredentialPayloadV1Schema,
    /** The account's own settings, such as its region. */
    configuration: z.optional(TeamCredentialDirectConnectedAccountConfigurationV1Schema),
}).check(z.refine(content => content.payload.secretRefs === undefined)));

const itemDataKeySchema = z.string().check(z.refine(
    value => readCanonicalPaddedBase64DecodedLength(value) === ENCRYPTED_DATA_KEY_V1_BYTES,
));

/**
 * Session grant content. A connected service carries its whole inline credential,
 * including a refresh token when the service refreshes. Saved Secret references
 * inside a credential are never delegated: the Machine receives values only.
 */
/** Deferred: the Team credential schemas it reads reach this module again through their own imports. */
export const MachineSessionSecretGrantContentV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('savedSecret'), value: z.string() }),
    z.strictObject({ kind: z.literal('followSource'), sourceDataEncryptionKeyBase64: itemDataKeySchema }),
    ConnectedServiceSessionGrantContentV1Schema,
    z.strictObject({
        kind: z.literal('brokerConnectedService'),
        authenticationModeId: ConnectedServiceSessionGrantContentV1Schema.shape.authenticationModeId,
        credentialRevision: ConnectedServiceCredentialRevisionV1Schema,
        packet: BrokerRentalSessionSignInPacketV1Schema,
    }),
    /** Direct Team material already opened and checked by the member's own device; never brokered. */
    z.strictObject({ kind: z.literal('teamCredential'), payload: TeamCredentialDirectMaterialPayloadV1Schema }),
    /** Secret values with no resource of their own: typed into the Preset or Agent, or inside a longer value. */
    z.strictObject({ kind: z.literal('startEnvironment'), values: z.record(z.string().check(z.minLength(1)), z.string()),
        crewStarts: z.optional(RetainedCrewRunStartsV1Schema),
        runOwnAgents: z.optional(z.array(RunOwnAgentV1Schema).check(z.minLength(1))) }),
    z.strictObject({ kind: z.literal('startSkills'), skills: z.array(StartSkillV1Schema).check(z.minLength(1)) }),
    /** A renewal replaces it whole, so what the person removed is gone. */
    z.strictObject({ kind: z.literal('startProject'), project: StartProjectV1Schema }),
    /** What a start with Full access carries itself: the sign-in made for this Machine, never an Account key. */
    z.strictObject({ kind: z.literal('requesterSignIn'), credentials: SessionRequesterBootstrapCredentialsV1Schema }),
    z.strictObject({ kind: z.literal('discussion'), dataKey: itemDataKeySchema }),
]));
export type MachineSessionSecretGrantContentV1 = z.infer<typeof MachineSessionSecretGrantContentV1Schema>;
