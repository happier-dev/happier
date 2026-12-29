import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { MachineInstallationStoredBindingSchema, MachineInstallationProofV1Schema, MachineInstallationPublicKeySchema,
    MachineInstallationXWingPublicKeySchema } from '../machines/identity/installationKeySchemas.js';
import { MachineAccessClassV1Schema } from '../machines/machineAccessV1.js';
import { ResourceCurrentAccountRecipientV1Schema } from '../teams/resourceGrantAccessV1.js';
import { readCanonicalPaddedBase64DecodedLength } from '../crypto/base64.js';
import { ENCRYPTED_DATA_KEY_V1_BYTES } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import type { SessionDataKeyCipher } from '../crypto/sessionDataKeyBundleV0.js';
import { PromptBundleActionEntryV1Schema } from '../prompts/library/promptBundleShapeV1.js';
import { ProjectAccountWorkspaceRefKeyV1Schema } from '../projects/workspaceRefKeyV1.js';
import { StartProjectV1Schema } from '../projects/projectAccountRowsV1.js';
import { SessionRequesterBootstrapCredentialsV1Schema } from '../sessions/creation/sessionRequesterBootstrapSchemasV1.js';
import { SkillSourceFolderNameV1Schema } from '../prompts/library/skills/skillLibraryItemV1.js';
import { DeploymentIdentifierV1Schema as id } from './deploymentIdentifiersV1.js';
import { ConnectedServiceCredentialRevisionV1Schema } from '../connect/connectedServiceSchemas.js';
import { QualifiedConnectedAccountCredentialPayloadV1Schema } from '../connect/qualifiedConnectedAccountContentEnvelope.js';
import { computeTeamCredentialSourceMemberKeyV1, TeamCredentialDirectConnectedAccountConfigurationV1Schema, TeamCredentialDirectMaterialPayloadV1Schema } from '../teams/credentials/directMaterialV1.js';
import { TeamCredentialDirectMaterialIdentityV1Schema } from '../teams/credentials/directMaterialCensusV1.js';
import { SessionTeamCredentialBindingIntentsV1Schema } from '../teams/credentials/sessionBindingIntentV1.js';
import { SessionTeamCredentialBindingRejectionV1Schema } from '../teams/credentials/sessionBindingRejectionV1.js';
import {
    MachineSessionSecretGrantSubjectV1Schema,
    MachineSessionSecretGrantV1Schema,
    machineSecretGrantSubjectKey,
    machineSecretGrantXWingContextV1,
    openMachineSecretGrantBoxV1,
    sealMachineSecretGrantBoxV1,
    type MachineSecretGrantIssuerV1,
    type MachineSessionSecretGrantSubjectV1,
    type MachineSessionSecretGrantV1,
} from './machineSecretGrantV1.js';

import { SessionTeamCredentialBindingMetadataPatchV1Schema } from '../teams/credentials/sessionBindingV1.js';
import {
    SessionMetadataTuplePatchSuccessV1Schema,
    SessionMetadataVersionConflictV1Schema,
} from '../sessions/metadata/sessionMetadataSchemasV1.js';

export const RESTRICTED_SPAWN_PUBLICATION_PROOF_HEADER = 'x-happier-restricted-spawn-publication-proof';

export const RestrictedSessionBirthPublishedSchema = z.strictObject({
    type: z.literal('machine-session-birth-published'), sessionId: id,
});
export type RestrictedSessionBirthPublished = Readonly<z.infer<typeof RestrictedSessionBirthPublishedSchema>>;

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

/**
 * Session grant content. A connected service carries its whole inline credential,
 * including a refresh token when the service refreshes. Saved Secret references
 * inside a credential are never delegated: the Machine receives values only.
 */
/** Deferred: the Team credential schemas it reads reach this module again through their own imports. */
export const MachineSessionSecretGrantContentV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('savedSecret'), value: z.string() }),
    z.strictObject({ kind: z.literal('followSource'), sourceDataEncryptionKeyBase64: z.string().check(z.refine(
        value => readCanonicalPaddedBase64DecodedLength(value) === ENCRYPTED_DATA_KEY_V1_BYTES,
    )) }),
    ConnectedServiceSessionGrantContentV1Schema,
    /** Direct Team material already opened and checked by the member's own device; never brokered. */
    z.strictObject({ kind: z.literal('teamCredential'), payload: TeamCredentialDirectMaterialPayloadV1Schema }),
    /** Secret values with no resource of their own: typed into the Preset or Agent, or inside a longer value. */
    z.strictObject({ kind: z.literal('startEnvironment'), values: z.record(z.string().check(z.minLength(1)), z.string()) }),
    z.strictObject({ kind: z.literal('startSkills'), skills: z.array(StartSkillV1Schema).check(z.minLength(1)) }),
    /** A renewal replaces it whole, so what the person removed is gone. */
    z.strictObject({ kind: z.literal('startProject'), project: StartProjectV1Schema }),
    /** What a start with Full access carries itself: the sign-in made for this Machine, never an Account key. */
    z.strictObject({ kind: z.literal('requesterSignIn'), credentials: SessionRequesterBootstrapCredentialsV1Schema }),
]));
export type MachineSessionSecretGrantContentV1 = z.infer<typeof MachineSessionSecretGrantContentV1Schema>;
const envelopeSchema = lazyZodSchema(() => z.strictObject({ subject: MachineSessionSecretGrantSubjectV1Schema, content: MachineSessionSecretGrantContentV1Schema }));

const teamConnectedAccountEnvelopeSchema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    sourceMemberKey: TeamCredentialDirectMaterialIdentityV1Schema,
    ciphertext: z.string().check(z.minLength(1)),
}));

/** Home can check pool membership without opening the installation's ciphertext. */
export function readTeamConnectedAccountSessionGrantEnvelopeV1(sealedContent: string) {
    if (!sealedContent.startsWith('{')) return null;
    try {
        const parsed = teamConnectedAccountEnvelopeSchema.safeParse(JSON.parse(sealedContent));
        return parsed.success ? parsed.data : null;
    } catch { return null; }
}

function connectedAccountSourceMemberKey(content: MachineSessionSecretGrantContentV1): string | undefined {
    if (content.kind === 'teamCredential' && content.payload.sourceMember.kind === 'connected_account') {
        return computeTeamCredentialSourceMemberKeyV1(content.payload.sourceMember);
    }
    return undefined;
}

/** Team material names the subject's resource. Its prepared revision can precede this Session grant's revision. */
function contentMatchesSubject(subject: MachineSessionSecretGrantSubjectV1, content: MachineSessionSecretGrantContentV1): boolean {
    if (subject.credential.kind !== content.kind) return false;
    if (subject.credential.kind === 'startProject' && content.kind === 'startProject' && subject.credential.workspaceRef) {
        const { id, serverId } = subject.credential.workspaceRef;
        const [ref] = content.project.rows.workspaceRefs;
        return content.project.rows.workspaceRefs.length === 1 && ref?.id === id && ref.serverId === serverId
            && ref.machineId === subject.machineId;
    }
    if (subject.credential.kind !== 'teamCredential' || content.kind !== 'teamCredential') return true;
    return content.payload.teamId === subject.credential.teamId && content.payload.resourceId === subject.credential.resourceId;
}

function admitEnvelope(subject: MachineSessionSecretGrantSubjectV1, content: MachineSessionSecretGrantContentV1): z.infer<typeof envelopeSchema> {
    const admitted = envelopeSchema.safeParse({ subject, content });
    if (!admitted.success || !contentMatchesSubject(admitted.data.subject, admitted.data.content)) {
        throw new Error('Session grant content does not match its subject');
    }
    return admitted.data;
}

function encodeEnvelope(subject: MachineSessionSecretGrantSubjectV1, content: MachineSessionSecretGrantContentV1): Uint8Array {
    return new TextEncoder().encode(JSON.stringify(admitEnvelope(subject, content)));
}

function readEnvelope(value: unknown, subject: MachineSessionSecretGrantSubjectV1): MachineSessionSecretGrantContentV1 | null {
    const opened = envelopeSchema.safeParse(value);
    if (!opened.success || !contentMatchesSubject(opened.data.subject, opened.data.content)
        || machineSecretGrantSubjectKey(opened.data.subject) !== machineSecretGrantSubjectKey(subject)) return null;
    const actual = opened.data.subject.credential;
    const expected = subject.credential;
    if (actual.kind === 'startProject' && expected.kind === 'startProject'
        && (actual.workspaceRef?.id !== expected.workspaceRef?.id || actual.workspaceRef?.serverId !== expected.workspaceRef?.serverId)) return null;
    return opened.data.content;
}

function decodeEnvelope(plaintext: Uint8Array, subject: MachineSessionSecretGrantSubjectV1): MachineSessionSecretGrantContentV1 | null {
    try {
        return readEnvelope(JSON.parse(new TextDecoder().decode(plaintext)), subject);
    } catch {
        return null;
    }
}

/** Seals one selected credential to the admitted installation for exactly one Session. */
export async function sealMachineSessionSecretGrantV1(input: Readonly<{
    issuer: MachineSecretGrantIssuerV1;
    subject: MachineSessionSecretGrantSubjectV1;
    installationXWingPublicKey: Uint8Array;
    /** The Session's own data key. `null` only for a plain Session. */
    sessionCipher: SessionDataKeyCipher | null;
    content: MachineSessionSecretGrantContentV1;
    randomBytes: (length: number) => Uint8Array;
}>): Promise<MachineSessionSecretGrantV1> {
    if (input.subject.credential.kind === 'followSource' && !input.sessionCipher) {
        throw new Error('Follow source grants require a Session cipher');
    }
    const plaintext = input.sessionCipher
        ? new TextEncoder().encode(await input.sessionCipher.seal(admitEnvelope(input.subject, input.content)))
        : encodeEnvelope(input.subject, input.content);
    try {
        const ciphertext = await sealMachineSecretGrantBoxV1({ plaintext, recipientXWingPublicKey: input.installationXWingPublicKey,
            context: machineSecretGrantXWingContextV1(input.subject, input.issuer), randomBytes: input.randomBytes });
        const sourceMemberKey = connectedAccountSourceMemberKey(input.content);
        const sealedContent = sourceMemberKey === undefined ? ciphertext : JSON.stringify({ v: 1, sourceMemberKey, ciphertext });
        return MachineSessionSecretGrantV1Schema.parse({ ...input.subject, sealedContent });
    } finally {
        plaintext.fill(0);
    }
}

/** The exact consumer read: the installation opens a grant only for the Session it is running. */
export async function openMachineSessionSecretGrantV1(input: Readonly<{
    /** This Machine's own Home and Account, never the Home's claim. */
    issuer: MachineSecretGrantIssuerV1;
    grant: MachineSessionSecretGrantV1;
    machineId: string;
    installationId: string;
    sessionId: string;
    installationXWingSeed: Uint8Array;
    /** The Session's own data key. `null` only for a plain Session: an encrypted one's grant opens with its key or not at all. */
    sessionCipher: SessionDataKeyCipher | null;
}>): Promise<MachineSessionSecretGrantContentV1 | null> {
    const parsed = MachineSessionSecretGrantV1Schema.safeParse(input.grant);
    if (!parsed.success || parsed.data.machineId !== input.machineId || parsed.data.installationId !== input.installationId
        || parsed.data.sessionId !== input.sessionId) return null;
    const { sealedContent, ...subject } = parsed.data;
    if (subject.credential.kind === 'followSource' && !input.sessionCipher) return null;
    const teamEnvelope = subject.credential.kind === 'teamCredential' ? readTeamConnectedAccountSessionGrantEnvelopeV1(sealedContent) : null;
    const plaintext = await openMachineSecretGrantBoxV1({ sealedContent: teamEnvelope?.ciphertext ?? sealedContent,
        recipientXWingSeed: input.installationXWingSeed, context: machineSecretGrantXWingContextV1(subject, input.issuer) });
    if (!plaintext) return null;
    try {
        let content: MachineSessionSecretGrantContentV1 | null;
        if (input.sessionCipher) {
            const opened = await input.sessionCipher.open(new TextDecoder().decode(plaintext));
            content = opened.status === 'authenticated' ? readEnvelope(opened.value, subject) : null;
        } else {
            content = decodeEnvelope(plaintext, subject);
        }
        // The metadata Home checked must describe the credential the Machine actually opens.
        return content && teamEnvelope?.sourceMemberKey === connectedAccountSourceMemberKey(content) ? content : null;
    } finally {
        plaintext.fill(0);
    }
}

const sessionTarget = { sessionId: id, machineId: id, installationId: id };

export const REQUESTER_SIGN_IN_RENEWAL_CHANGE_PREFIX_V1 = 'requester-sign-in-renewal:';
export const REQUESTER_SIGN_IN_RENEWALS_PATH_V1 = '/v1/sessions/machine-secret-grants/requester-sign-in-renewals';
export const RequesterSignInRenewalsResponseV1Schema = lazyZodSchema(() => z.strictObject({
    sessions: z.array(z.strictObject({ sessionId: id, restoredAt: z.number().check(z.int(), z.nonnegative()) })),
}));
/** Body digested into the installation proof for the Machine's read. */
export const SessionSecretGrantMachineBodyV1Schema = z.strictObject({ operation: z.literal('read'), ...sessionTarget });
export type SessionSecretGrantMachineBodyV1 = z.infer<typeof SessionSecretGrantMachineBodyV1Schema>;

/**
 * One Session grant route. `set` comes from the issuer that holds the Account key
 * (a trusted device starting the Session, or renewing a sign-in the Session already
 * has); `read` comes from the admitted Machine installation and carries its
 * installation proof.
 */
export const SessionSecretGrantRequestV1Schema = lazyZodSchema(() => z.discriminatedUnion('operation', [
    z.strictObject({ operation: z.literal('set'), ...sessionTarget, grants: z.array(MachineSessionSecretGrantV1Schema), requesterSignInId: z.optional(id),
        modelChange: z.optional(SessionTeamCredentialBindingMetadataPatchV1Schema),
        project: z.optional(z.nullable(ProjectAccountWorkspaceRefKeyV1Schema)) }),
    /** The member's direct Team picks for a start on another person's Machine, which creates the Session without them.
     *  Sent before `set`, because the member's device can open Team material for a Session only after its pick exists. */
    z.strictObject({ operation: z.literal('pick'), ...sessionTarget,
        teamCredentialBindings: SessionTeamCredentialBindingIntentsV1Schema.check(z.minLength(1)),
        modelChange: z.optional(z.literal(true)) }),
    z.strictObject({ ...SessionSecretGrantMachineBodyV1Schema.shape, proof: MachineInstallationProofV1Schema }),
]));
export type SessionSecretGrantRequestV1 = z.infer<typeof SessionSecretGrantRequestV1Schema>;

export const SessionSecretGrantErrorV1Schema = z.enum(['session_unavailable', 'machine_unavailable', 'grant_invalid', 'grant_missing']);
/** The Team owner's reason for a refused Team credential. */
const teamCredentialGrantRefusal = z.union([SessionTeamCredentialBindingRejectionV1Schema, z.literal('binding_missing')]);
/**
 * A stored Team credential grant Home no longer releases, with the Team owner's
 * reason: the member left, lost direct receipt, the resource changed or its
 * Session-use policy ended. Leaving or a change deletes no grant row, so `read`
 * re-checks each one; `binding_missing` means the Session's direct pick is gone.
 */
export const SessionSecretGrantWithheldV1Schema = lazyZodSchema(() => z.strictObject({ subject: MachineSessionSecretGrantSubjectV1Schema,
    reason: teamCredentialGrantRefusal }));
export type SessionSecretGrantWithheldV1 = z.infer<typeof SessionSecretGrantWithheldV1Schema>;
export const SessionSecretGrantResultV1Schema = lazyZodSchema(() => z.union([
    z.strictObject({ ok: z.literal(true), grants: z.array(MachineSessionSecretGrantV1Schema),
        withheld: z.optional(z.array(SessionSecretGrantWithheldV1Schema)),
        metadataWrite: z.optional(z.union([SessionMetadataTuplePatchSuccessV1Schema, SessionMetadataVersionConflictV1Schema])) }),
    z.strictObject({ ok: z.literal(false), error: SessionSecretGrantErrorV1Schema, reason: z.optional(teamCredentialGrantRefusal) }),
]));
export type SessionSecretGrantResultV1 = z.infer<typeof SessionSecretGrantResultV1Schema>;

const sessionGrantInstallationSchema = lazyZodSchema(() => z.strictObject({
    installationId: id,
    accessClass: MachineAccessClassV1Schema,
    installationPublicKey: MachineInstallationPublicKeySchema,
    installationXWingPublicKey: MachineInstallationXWingPublicKeySchema,
    installationBinding: z.optional(MachineInstallationStoredBindingSchema),
    custodianRecipient: z.optional(ResourceCurrentAccountRecipientV1Schema),
}));

const sessionProjectSelectionSchema = lazyZodSchema(() => z.strictObject({
    machineId: id,
    installationId: id,
    homeId: id,
    custodianAccountId: id,
    installation: sessionGrantInstallationSchema,
    workspaceRef: z.nullable(ProjectAccountWorkspaceRefKeyV1Schema),
    hasProject: z.boolean(),
}));
export type SessionProjectSelectionV1 = z.infer<typeof sessionProjectSelectionSchema>;

/**
 * The sign-ins and the Project one Session on another person's Machine has from its own person, and the installation they
 * are sealed to: what that person's own device needs to seal them again. `null` when there is nothing they may renew.
 */
export const SessionLentAccountsResponseV1Schema = lazyZodSchema(() => z.strictObject({
    lent: z.nullable(z.strictObject({
        homeId: z.string().check(z.minLength(1)),
        custodianAccountId: z.string().check(z.minLength(1)),
        subjects: z.array(MachineSessionSecretGrantSubjectV1Schema).check(z.minLength(1)),
        installation: sessionGrantInstallationSchema,
    })),
    projectSelection: z.optional(z.nullable(sessionProjectSelectionSchema)),
}));
export type SessionLentAccountsV1 = NonNullable<z.infer<typeof SessionLentAccountsResponseV1Schema>['lent']>;

export function computeSessionSecretGrantRequestDigestV1(body: SessionSecretGrantMachineBodyV1): string {
    return computeCanonicalDomainSeparatedDigest('happier-session-secret-grant-v1', [createCanonicalJsonSigningInput(body)]);
}
