import { exactAnswerPart, createAnswerReadSchema } from '../json/storedReadSchema.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { QualifiedConnectedAccountRefSchema, sameQualifiedConnectedAccountRef } from '../connect/qualifiedConnectedAccountPersistence.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { MachineInstallationStoredBindingSchema, MachineInstallationProofV1Schema, MachineInstallationMlDsa65PublicKeySchema,
    MachineInstallationXWingPublicKeySchema } from '../machines/identity/installationKeySchemas.js';
import { MachineAccessClassV1Schema } from '../machines/machineAccessV1.js';
import { ExternalActionInstallationRecipientV1Schema } from '../actions/externalActionInstallationRecipientV1.js';
import type { SessionDataKeyCipher } from '../crypto/sessionDataKeyBundleV0.js';
import { ProjectAccountWorkspaceRefKeyV1Schema } from '../projects/workspaceRefKeyV1.js';
import { DeploymentIdentifierV1Schema as id } from './deploymentIdentifiersV1.js';
import { computeTeamCredentialSourceMemberKeyV1 } from '../teams/credentials/directMaterialV1.js';
import { ConnectedServiceSessionGrantContentV1Schema, MachineSessionSecretGrantContentV1Schema, type MachineSessionSecretGrantContentV1 } from './machineSessionSecretGrantContentV1.js';
import { openBrokerRentalSessionSignInV1, verifyBrokerRentalSessionSignInPacketV1 } from '../broker/brokerRentalReceiptV1.js';
import { deriveManagedRestrictedMachineIdV1, type InstalledRentalBrokerPinV1 } from '../machines/enrollmentV1.js';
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

export {
    ConnectedServiceSessionGrantContentV1Schema,
    MachineSessionSecretGrantContentV1Schema,
    StartSkillV1Schema,
    type MachineSessionSecretGrantContentV1,
    type StartSkillV1,
} from './machineSessionSecretGrantContentV1.js';

/** The same work proof covers the exact loan and its installation-bound ciphertext. */
export function sessionConnectedAccountPickProofRequestV1(
    homeId: string, accountId: string, grant: MachineSessionSecretGrantV1,
) {
    const { v, kind, sessionId, machineId, installationId, credential, sealedContent } = grant;
    return { kind: 'session_connected_account_pick', homeId, accountId,
        grant: { v, kind, sessionId, machineId, installationId, credential, sealedContent } };
}

export const RESTRICTED_SPAWN_PUBLICATION_PROOF_HEADER = 'x-happier-restricted-spawn-publication-proof';

export const RestrictedSessionBirthPublishedSchema = z.strictObject({
    type: z.literal('machine-session-birth-published'), sessionId: id,
});
export type RestrictedSessionBirthPublished = Readonly<z.infer<typeof RestrictedSessionBirthPublishedSchema>>;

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
    if (content.kind === 'brokerConnectedService') {
        const { scope } = content.packet;
        return subject.credential.kind === 'connectedService' && scope.sessionId === subject.sessionId
            && scope.machineId === subject.machineId && scope.installationId === subject.installationId
            && sameQualifiedConnectedAccountRef(scope.ref, subject.credential)
            && scope.authenticationModeId === content.authenticationModeId;
    }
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

/** Another item's key goes to an encrypted Session only. */
function isEncryptedSessionOnly({ credential }: MachineSessionSecretGrantSubjectV1): boolean {
    return credential.kind === 'followSource' || credential.kind === 'discussion';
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
    if (isEncryptedSessionOnly(input.subject) && !input.sessionCipher) {
        throw new Error('This grant requires a Session cipher');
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

export type OpenedMachineSessionSecretGrantContentV1 = Exclude<MachineSessionSecretGrantContentV1, { kind: 'brokerConnectedService' }>
    & Readonly<{ brokerRental?: true }>;

/** The exact consumer read: the installation opens a grant only for the Session it is running. */
export async function openMachineSessionSecretGrantV1(input: Readonly<{
    /** This Machine's own Home and Account, never the Home's claim. */
    issuer: MachineSecretGrantIssuerV1;
    /** Custodian of the admitted installation. Only the installed reader opens a rental packet. */
    rentalCustodianAccountId?: string;
    rentalBroker?: InstalledRentalBrokerPinV1;
    grant: MachineSessionSecretGrantV1;
    machineId: string;
    installationId: string;
    sessionId: string;
    installationXWingSeed: Uint8Array;
    /** The Session's own data key. `null` only for a plain Session: an encrypted one's grant opens with its key or not at all. */
    sessionCipher: SessionDataKeyCipher | null;
}>): Promise<OpenedMachineSessionSecretGrantContentV1 | null> {
    const parsed = MachineSessionSecretGrantV1Schema.safeParse(input.grant);
    if (!parsed.success || parsed.data.machineId !== input.machineId || parsed.data.installationId !== input.installationId
        || parsed.data.sessionId !== input.sessionId) return null;
    const { sealedContent, scopedWorkProofs: _proofs, ...subject } = parsed.data;
    if (isEncryptedSessionOnly(subject) && !input.sessionCipher) return null;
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
        if (!content || teamEnvelope?.sourceMemberKey !== connectedAccountSourceMemberKey(content)) return null;
        if (content.kind !== 'brokerConnectedService') return content;
        const { packet, credentialRevision, authenticationModeId } = content;
        const pin = input.rentalBroker;
        const { homeId, accountId, managedId, installationId, brokerId } = packet.scope;
        if (!pin || pin.homeId !== homeId || pin.managedId !== managedId || pin.machineId !== subject.machineId
            || pin.installationId !== installationId || pin.brokerId !== brokerId || packet.scope.sessionId !== subject.sessionId
            || homeId !== input.issuer.homeId || accountId !== input.issuer.accountId || !input.rentalCustodianAccountId
            || deriveManagedRestrictedMachineIdV1({ homeId, accountId: input.rentalCustodianAccountId, managedId, installationId }) !== subject.machineId) {
            return null;
        }
        if (!await verifyBrokerRentalSessionSignInPacketV1(packet, pin.receiptPublicKey, packet.scope)) return null;
        const payload = await openBrokerRentalSessionSignInV1({ packet, recipientXWingSeed: input.installationXWingSeed });
        const credential = ConnectedServiceSessionGrantContentV1Schema.safeParse({
            kind: 'connectedService', credentialRevision, authenticationModeId, payload,
        });
        return credential.success ? { ...credential.data, brokerRental: true } : null;
    } finally {
        plaintext.fill(0);
    }
}

const sessionTarget = { sessionId: id, machineId: id, installationId: id };

export const REQUESTER_SIGN_IN_RENEWAL_CHANGE_PREFIX_V1 = 'requester-sign-in-renewal:';
export const REQUESTER_SIGN_IN_RENEWALS_PATH_V1 = '/v1/sessions/machine-secret-grants/requester-sign-in-renewals';
export const RequesterSignInRenewalsResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
    sessions: z.array(z.strictObject({ sessionId: id, restoredAt: z.number().check(z.int(), z.nonnegative()) })),
})));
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
        optionalConnectedAccounts: z.optional(z.array(asProtocolZod(QualifiedConnectedAccountRefSchema))),
        modelChange: z.optional(SessionTeamCredentialBindingMetadataPatchV1Schema),
        project: z.optional(z.nullable(ProjectAccountWorkspaceRefKeyV1Schema)), connectedAccountPick: z.optional(z.literal(true)) }),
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
export const SessionSecretGrantResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.union([
    z.strictObject({ ok: z.literal(true), grants: z.array(exactAnswerPart(MachineSessionSecretGrantV1Schema)),
        withheld: z.optional(z.array(SessionSecretGrantWithheldV1Schema)),
        metadataWrite: z.optional(z.union([SessionMetadataTuplePatchSuccessV1Schema, SessionMetadataVersionConflictV1Schema])) }),
    z.strictObject({ ok: z.literal(false), error: SessionSecretGrantErrorV1Schema, reason: z.optional(teamCredentialGrantRefusal) }),
])));
export type SessionSecretGrantResultV1 = z.infer<typeof SessionSecretGrantResultV1Schema>;

const sessionGrantInstallationSchema = lazyZodSchema(() => z.strictObject({
    installationId: id,
    accessClass: MachineAccessClassV1Schema,
    installationMlDsa65PublicKey: MachineInstallationMlDsa65PublicKeySchema,
    installationXWingPublicKey: MachineInstallationXWingPublicKeySchema,
    installationBinding: z.optional(MachineInstallationStoredBindingSchema),
    custodianRecipient: ExternalActionInstallationRecipientV1Schema.shape.custodianRecipient,
}));

const sessionProjectSelectionSchema = lazyZodSchema(() => z.strictObject({
    machineId: id,
    installationId: id,
    homeId: id,
    custodianAccountId: id,
    installation: sessionGrantInstallationSchema,
    /** The computer keeps no sign-in of the Session's person: their access there or the computer itself is Restricted. */
    accessRestricted: z.optional(z.literal(true)),
    workspaceRef: z.nullable(ProjectAccountWorkspaceRefKeyV1Schema),
    hasProject: z.boolean(),
}));
export type SessionProjectSelectionV1 = z.infer<typeof sessionProjectSelectionSchema>;

/**
 * The sign-ins and the Project one Session on another person's Machine has from its own person, and the installation they
 * are sealed to: what that person's own device needs to seal them again. `null` when there is nothing they may renew.
 */
export const SessionLentAccountsResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
    lent: z.nullable(z.strictObject({
        homeId: z.string().check(z.minLength(1)),
        custodianAccountId: z.string().check(z.minLength(1)),
        subjects: z.array(MachineSessionSecretGrantSubjectV1Schema).check(z.minLength(1)),
        connectedAccountPicks: z.optional(z.array(MachineSessionSecretGrantV1Schema)),
        installation: sessionGrantInstallationSchema,
    })),
    projectSelection: z.optional(z.nullable(sessionProjectSelectionSchema)),
})));
export type SessionLentAccountsV1 = NonNullable<z.infer<typeof SessionLentAccountsResponseV1Schema>['lent']>;

export function computeSessionSecretGrantRequestDigestV1(body: SessionSecretGrantMachineBodyV1): string {
    return computeCanonicalDomainSeparatedDigest('happier-session-secret-grant-v1', [createCanonicalJsonSigningInput(body)]);
}
