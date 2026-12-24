import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { computeCanonicalDomainSeparatedDigest, encodeCanonicalLengthDelimited } from '../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { AccountPqCurrentBindingProofSchema, verifyAccountPqCurrentBinding } from '../crypto/accountPqCurrentBinding.js';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES, signInitialAccountMlDsa65Proof, verifyAccountMlDsa65 } from '../crypto/accountMlDsa65.js';
import { ED25519_PUBLIC_KEY_BYTES, ED25519_SECRET_KEY_BYTES, ED25519_SIGNATURE_BYTES, signEd25519Message, verifyEd25519Signature } from '../crypto/ed25519.js';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { MachineInstallationProofV1Schema } from '../machines/identity/installationKeySchemas.js';
import {
    MachineInstallationBindingV1Schema,
    verifyMachineInstallationBindingV1,
    type MachineInstallationBindingV1,
} from '../machines/identity/machineInstallationBindingV1.js';
import type { SessionDataKeyCipher } from '../crypto/sessionDataKeyBundleV0.js';
import { decodeCanonicalBase64UrlFixedLength, encodeCanonicalBase64Url } from '../machines/peer/mediation/strictBase64Url.js';
import { DeploymentIdentifierV1Schema as id } from './deploymentIdentifiersV1.js';
import { ConnectedServiceCredentialRevisionV1Schema } from '../connect/connectedServiceSchemas.js';
import { QualifiedConnectedAccountCredentialPayloadV1Schema } from '../connect/qualifiedConnectedAccountContentEnvelope.js';
import { TeamCredentialDirectMaterialPayloadV1Schema } from '../teams/credentials/directMaterialV1.js';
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

export const RESTRICTED_SPAWN_PUBLICATION_PROOF_HEADER = 'x-happier-restricted-spawn-publication-proof';

export const RestrictedSessionBirthPublishedSchema = z.strictObject({
    type: z.literal('machine-session-birth-published'), sessionId: id,
});
export type RestrictedSessionBirthPublished = Readonly<z.infer<typeof RestrictedSessionBirthPublishedSchema>>;

/**
 * Session grant content. A connected service carries its whole inline credential,
 * including a refresh token when the service refreshes. Saved Secret references
 * inside a credential are never delegated: the Machine receives values only.
 */
/** Deferred: the Team credential schemas it reads reach this module again through their own imports. */
export const MachineSessionSecretGrantContentV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('savedSecret'), value: z.string() }),
    z.strictObject({
        kind: z.literal('connectedService'),
        authenticationModeId: z.string().check(z.minLength(1), z.maxLength(256)),
        /** The Account credential revision this content was read from or refreshed against. */
        credentialRevision: ConnectedServiceCredentialRevisionV1Schema,
        accountRefreshSignature: z.optional(MachineInstallationBindingV1Schema.shape.accountSignature),
        payload: QualifiedConnectedAccountCredentialPayloadV1Schema,
    }).check(z.refine(content => content.payload.secretRefs === undefined)),
    /** Direct Team material already opened and checked by the member's own device; never brokered. */
    z.strictObject({ kind: z.literal('teamCredential'), payload: TeamCredentialDirectMaterialPayloadV1Schema }),
]));
export type MachineSessionSecretGrantContentV1 = z.infer<typeof MachineSessionSecretGrantContentV1Schema>;
type ConnectedServiceContent = Extract<MachineSessionSecretGrantContentV1, { kind: 'connectedService' }>;

function accountRefreshGrantSigningInput(
    issuer: MachineSecretGrantIssuerV1,
    subject: MachineSessionSecretGrantSubjectV1,
    content: ConnectedServiceContent,
): Uint8Array {
    return encodeCanonicalLengthDelimited([
        'happier:machine-secret-grant:account-refresh:grant:v1', issuer.homeId, issuer.accountId,
        machineSecretGrantSubjectKey(subject), content.authenticationModeId, content.credentialRevision,
    ]);
}

/** Prove that the Account delegated this exact refresh scope and credential revision. */
export async function verifyMachineSessionRefreshGrantV1(input: Readonly<{
    issuer: SessionRefreshPairedAccountV1;
    subject: MachineSessionSecretGrantSubjectV1;
    content: ConnectedServiceContent;
}>): Promise<boolean> {
    if (input.subject.credential.kind !== 'connectedService' || !input.content.accountRefreshSignature) return false;
    const signature = decodeCanonicalBase64UrlFixedLength(input.content.accountRefreshSignature, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
    const key = decodeCanonicalBase64UrlFixedLength(input.issuer.accountMlDsa65Pk, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
    return !!signature && !!key && await verifyAccountMlDsa65(accountRefreshGrantSigningInput(input.issuer, input.subject, input.content), signature, key);
}

const envelopeSchema = z.strictObject({ subject: MachineSessionSecretGrantSubjectV1Schema, content: MachineSessionSecretGrantContentV1Schema });

/** Content belongs to its subject: same kind, and Team material names the subject's exact resource revision. */
function contentMatchesSubject(subject: MachineSessionSecretGrantSubjectV1, content: MachineSessionSecretGrantContentV1): boolean {
    if (subject.credential.kind !== content.kind) return false;
    if (subject.credential.kind !== 'teamCredential' || content.kind !== 'teamCredential') return true;
    return content.payload.teamId === subject.credential.teamId && content.payload.resourceId === subject.credential.resourceId
        && content.payload.resourceRevision === subject.credential.resourceRevision;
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
    /** Supplied only by the Account at initial issuance of a refreshable connected-service grant. */
    authorizeRefresh?: Readonly<{ recoverySecret: Uint8Array; accountMlDsa65Pk: string }>;
    randomBytes: (length: number) => Uint8Array;
}>): Promise<MachineSessionSecretGrantV1> {
    let content = input.content;
    if (input.authorizeRefresh) {
        const issuer = { ...input.issuer, accountMlDsa65Pk: input.authorizeRefresh.accountMlDsa65Pk };
        const service = requireConnectedService(input.subject, content);
        const signature = await signInitialAccountMlDsa65Proof(accountRefreshGrantSigningInput(issuer, input.subject, service),
            input.authorizeRefresh.recoverySecret, input.randomBytes);
        content = { ...service, accountRefreshSignature: encodeCanonicalBase64Url(signature) };
        if (!await verifyMachineSessionRefreshGrantV1({ issuer, subject: input.subject, content })) {
            throw new Error('Current Account key is required to authorize Session grant refresh');
        }
    }
    const plaintext = input.sessionCipher
        ? new TextEncoder().encode(await input.sessionCipher.seal(admitEnvelope(input.subject, content)))
        : encodeEnvelope(input.subject, content);
    try {
        const sealedContent = await sealMachineSecretGrantBoxV1({ plaintext, recipientXWingPublicKey: input.installationXWingPublicKey,
            context: machineSecretGrantXWingContextV1(input.subject, input.issuer), randomBytes: input.randomBytes });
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
    const plaintext = await openMachineSecretGrantBoxV1({ sealedContent, recipientXWingSeed: input.installationXWingSeed,
        context: machineSecretGrantXWingContextV1(subject, input.issuer) });
    if (!plaintext) return null;
    try {
        if (!input.sessionCipher) return decodeEnvelope(plaintext, subject);
        const opened = await input.sessionCipher.open(new TextDecoder().decode(plaintext));
        return opened.status === 'authenticated' ? readEnvelope(opened.value, subject) : null;
    } finally {
        plaintext.fill(0);
    }
}

function accountRefreshContext(subject: MachineSessionSecretGrantSubjectV1, issuer: MachineSecretGrantIssuerV1): Uint8Array {
    return new TextEncoder().encode(`happier:machine-secret-grant:account-refresh:v1\0${
        JSON.stringify([issuer.homeId, issuer.accountId])}\0${machineSecretGrantSubjectKey(subject)}`);
}

export type SessionRefreshPairedAccountV1 = Readonly<{
    homeId: string;
    accountId: string;
    /** From authenticated pairing or the Account's locally held recovery key. */
    accountMlDsa65Pk: string;
}>;

const signedAccountRefreshSchema = z.strictObject({
    v: z.literal(1),
    binding: MachineInstallationBindingV1Schema,
    accountRecipientFingerprint: z.string().check(z.refine(value => decodeCanonicalBase64UrlFixedLength(value, 32) !== null)),
    sealedContent: z.string().check(z.minLength(1)),
    installationSignature: z.string().check(z.refine(value =>
        decodeCanonicalBase64UrlFixedLength(value, ED25519_SIGNATURE_BYTES) !== null)),
});

function accountRefreshRecipientFingerprint(publicKey: Uint8Array): string {
    return computeCanonicalDomainSeparatedDigest('happier:machine-secret-grant:account-refresh:recipient:v1', [publicKey]);
}

function accountRefreshSigningInput(
    subject: MachineSessionSecretGrantSubjectV1,
    binding: MachineInstallationBindingV1,
    accountRecipientFingerprint: string,
    sealedContent: string,
): Uint8Array {
    return encodeCanonicalLengthDelimited([
        'happier:machine-secret-grant:account-refresh:installation-signature:v1',
        binding.homeId,
        binding.accountId,
        machineSecretGrantSubjectKey(subject),
        binding.accountSignature,
        accountRecipientFingerprint,
        sealedContent,
    ]);
}

async function verifyRefreshInstallation(
    subject: MachineSessionSecretGrantSubjectV1,
    binding: MachineInstallationBindingV1,
    pairedAccount: SessionRefreshPairedAccountV1,
): Promise<Uint8Array | null> {
    const verified = await verifyMachineInstallationBindingV1({
        binding,
        expected: {
            v: 1,
            homeId: pairedAccount.homeId,
            accountId: pairedAccount.accountId,
            machineId: subject.machineId,
            installationId: subject.installationId,
            installationEd25519Pk: binding.installationEd25519Pk,
            installationXWingPk: binding.installationXWingPk,
        },
        accountMlDsa65Pk: pairedAccount.accountMlDsa65Pk,
    });
    return verified && decodeCanonicalBase64UrlFixedLength(verified.installationEd25519Pk, ED25519_PUBLIC_KEY_BYTES);
}

/** Resolve the Account recipient and check the installation before spending a single-use provider token. */
export async function resolveMachineSessionRefreshRecipientV1(input: Readonly<{
    subject: MachineSessionSecretGrantSubjectV1;
    binding: MachineInstallationBindingV1;
    pairedAccount: SessionRefreshPairedAccountV1;
    accountRecipientProof: unknown;
    installationEd25519SecretKey: Uint8Array;
}>): Promise<Uint8Array | null> {
    if (input.installationEd25519SecretKey.length !== ED25519_SECRET_KEY_BYTES) return null;
    const key = await verifyRefreshInstallation(input.subject, input.binding, input.pairedAccount);
    const proof = AccountPqCurrentBindingProofSchema.safeParse(input.accountRecipientProof);
    if (!key || !proof.success || proof.data.binding.mlDsa65Pk !== input.pairedAccount.accountMlDsa65Pk) return null;
    const challenge = encodeCanonicalLengthDelimited(['happier:machine-secret-grant:refresh-signer:v1']);
    if (!verifyEd25519Signature(challenge, signEd25519Message(challenge, input.installationEd25519SecretKey), key)) return null;
    const admitted = await verifyAccountPqCurrentBinding(proof.data, {
        homeId: input.pairedAccount.homeId,
        accountId: input.pairedAccount.accountId,
        ed25519Pk: proof.data.binding.ed25519Pk,
    });
    return admitted && decodeCanonicalBase64UrlFixedLength(admitted.binding.xWingDraft11Pk, XWING_DRAFT11_PUBLIC_KEY_BYTES);
}

function requireConnectedService(subject: MachineSessionSecretGrantSubjectV1, content: MachineSessionSecretGrantContentV1): ConnectedServiceContent {
    if (subject.credential.kind !== 'connectedService' || content.kind !== 'connectedService') {
        throw new Error('Only a connected service Session grant has a refresh to return');
    }
    return content;
}

/**
 * Refresh write-back rule (owner decision 1, refinement R6). A Machine that refreshes
 * a Session's connected service never writes Account-scoped storage: it cannot open
 * or seal the Account credential. It returns the refreshed credential write-only,
 * sealed to the Account's X-Wing public key under this exact grant subject, and the
 * existing connected-service owner on a trusted device imports it as the only writer
 * of the Account copy. Its own next use comes from its re-sealed Session grant.
 */
export async function sealMachineSessionRefreshForAccountV1(input: Readonly<{
    subject: MachineSessionSecretGrantSubjectV1;
    accountXWingPublicKey: Uint8Array;
    content: MachineSessionSecretGrantContentV1;
    binding: MachineInstallationBindingV1;
    installationEd25519SecretKey: Uint8Array;
    randomBytes: (length: number) => Uint8Array;
}>): Promise<string> {
    const plaintext = encodeEnvelope(input.subject, requireConnectedService(input.subject, input.content));
    try {
        const sealedContent = await sealMachineSecretGrantBoxV1({ plaintext, recipientXWingPublicKey: input.accountXWingPublicKey,
            context: accountRefreshContext(input.subject, input.binding), randomBytes: input.randomBytes });
        const accountRecipientFingerprint = accountRefreshRecipientFingerprint(input.accountXWingPublicKey);
        const installationSignature = encodeCanonicalBase64Url(signEd25519Message(
            accountRefreshSigningInput(input.subject, input.binding, accountRecipientFingerprint, sealedContent),
            input.installationEd25519SecretKey,
        ));
        return JSON.stringify(signedAccountRefreshSchema.parse({
            v: 1, binding: input.binding, accountRecipientFingerprint, sealedContent, installationSignature,
        }));
    } finally {
        plaintext.fill(0);
    }
}

/** Trusted-device import read: only an Account X-Wing seed opens it, only under its exact subject. */
export async function openMachineSessionRefreshForAccountV1(input: Readonly<{
    subject: MachineSessionSecretGrantSubjectV1;
    envelope: string;
    accountXWingSeed: Uint8Array;
    pairedAccount?: SessionRefreshPairedAccountV1;
    /** Trusted Account state must confirm the admitted installation is still current. */
    isCurrentInstallation(binding: MachineInstallationBindingV1): Promise<boolean>;
}>): Promise<ConnectedServiceContent | null> {
    if (input.subject.credential.kind !== 'connectedService' || !input.pairedAccount) return null;
    let envelope: unknown;
    try {
        envelope = JSON.parse(input.envelope);
    } catch {
        return null;
    }
    const parsed = signedAccountRefreshSchema.safeParse(envelope);
    if (!parsed.success) return null;
    const { binding, accountRecipientFingerprint, sealedContent, installationSignature } = parsed.data;
    const key = await verifyRefreshInstallation(input.subject, binding, input.pairedAccount);
    const signature = decodeCanonicalBase64UrlFixedLength(installationSignature, ED25519_SIGNATURE_BYTES);
    if (!key || !signature || !verifyEd25519Signature(
        accountRefreshSigningInput(input.subject, binding, accountRecipientFingerprint, sealedContent), signature, key,
    )) {
        return null;
    }
    // The local seed is the independent recipient authority. A signed fingerprint must name it.
    const { createXWingDraft11Recipient } = await import('../crypto/xWingDraft11.js');
    const recipient = await createXWingDraft11Recipient(input.accountXWingSeed);
    recipient.secretKey.fill(0);
    if (accountRefreshRecipientFingerprint(recipient.publicKey) !== accountRecipientFingerprint) return null;
    const plaintext = await openMachineSecretGrantBoxV1({ sealedContent, recipientXWingSeed: input.accountXWingSeed,
        context: accountRefreshContext(input.subject, input.pairedAccount) });
    if (!plaintext) return null;
    try {
        const content = decodeEnvelope(plaintext, input.subject);
        if (content?.kind !== 'connectedService' || !await verifyMachineSessionRefreshGrantV1({
            issuer: input.pairedAccount, subject: input.subject, content,
        }) || !await input.isCurrentInstallation(binding)) return null;
        return content;
    } finally {
        plaintext.fill(0);
    }
}

const sessionTarget = { sessionId: id, machineId: id, installationId: id };
const machineBodies = [
    z.strictObject({ operation: z.literal('read'), ...sessionTarget }),
    /** The Machine replaces its own Session grant after a refresh and returns the Account copy write-only. */
    z.strictObject({ operation: z.literal('refresh'), ...sessionTarget, grant: MachineSessionSecretGrantV1Schema,
        accountRefreshEnvelope: z.string().check(z.minLength(1)) }),
] as const;
/** Body digested into the installation proof for the Machine operations. */
export const SessionSecretGrantMachineBodyV1Schema = z.discriminatedUnion('operation', [...machineBodies]);
export type SessionSecretGrantMachineBodyV1 = z.infer<typeof SessionSecretGrantMachineBodyV1Schema>;

/**
 * One Session grant route. `set` comes from the issuer that holds the Account key
 * (a trusted device starting the Session); `read` and `refresh` come from the
 * admitted Machine installation and carry its installation proof.
 */
export const SessionSecretGrantRequestV1Schema = lazyZodSchema(() => z.discriminatedUnion('operation', [
    z.strictObject({ operation: z.literal('set'), ...sessionTarget, grants: z.array(MachineSessionSecretGrantV1Schema) }),
    /** The member's direct Team picks for a start on another person's Machine, which creates the Session without them.
     *  Sent before `set`, because the member's device can open Team material for a Session only after its pick exists. */
    z.strictObject({ operation: z.literal('pick'), ...sessionTarget,
        teamCredentialBindings: SessionTeamCredentialBindingIntentsV1Schema.check(z.minLength(1)) }),
    z.strictObject({ ...machineBodies[0].shape, proof: MachineInstallationProofV1Schema }),
    z.strictObject({ ...machineBodies[1].shape, proof: MachineInstallationProofV1Schema }),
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
export const SessionSecretGrantWithheldV1Schema = z.strictObject({ subject: MachineSessionSecretGrantSubjectV1Schema,
    reason: teamCredentialGrantRefusal });
export type SessionSecretGrantWithheldV1 = z.infer<typeof SessionSecretGrantWithheldV1Schema>;
export const SessionSecretGrantResultV1Schema = z.union([
    z.strictObject({ ok: z.literal(true), grants: z.array(MachineSessionSecretGrantV1Schema),
        withheld: z.optional(z.array(SessionSecretGrantWithheldV1Schema)) }),
    z.strictObject({ ok: z.literal(false), error: SessionSecretGrantErrorV1Schema, reason: z.optional(teamCredentialGrantRefusal) }),
]);
export type SessionSecretGrantResultV1 = z.infer<typeof SessionSecretGrantResultV1Schema>;

/** A pending refreshed credential for the trusted device to import into the Account copy. */
export const SessionRefreshImportV1Schema = z.strictObject({ subject: MachineSessionSecretGrantSubjectV1Schema,
    accountRefreshEnvelope: z.string().check(z.minLength(1)) });
export type SessionRefreshImportV1 = z.infer<typeof SessionRefreshImportV1Schema>;

export function computeSessionSecretGrantRequestDigestV1(body: SessionSecretGrantMachineBodyV1): string {
    return computeCanonicalDomainSeparatedDigest('happier-session-secret-grant-v1', [createCanonicalJsonSigningInput(body)]);
}
