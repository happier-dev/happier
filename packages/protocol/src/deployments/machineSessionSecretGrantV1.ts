import { z } from '../zodRuntimePolicy.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { MachineInstallationProofV1Schema } from '../machines/identity/installationKeySchemas.js';
import { DeploymentIdentifierV1Schema as id } from './deploymentIdentifiersV1.js';
import { ConnectedServiceCredentialRevisionV1Schema } from '../connect/connectedServiceSchemas.js';
import { QualifiedConnectedAccountCredentialPayloadV1Schema } from '../connect/qualifiedConnectedAccountContentEnvelope.js';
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

/**
 * Session grant content. A connected service carries its whole inline credential,
 * including a refresh token when the service refreshes. Saved Secret references
 * inside a credential are never delegated: the Machine receives values only.
 */
export const MachineSessionSecretGrantContentV1Schema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('savedSecret'), value: z.string() }),
    z.strictObject({
        kind: z.literal('connectedService'),
        authenticationModeId: z.string().check(z.minLength(1), z.maxLength(256)),
        /** The Account credential revision this content was read from or refreshed against. */
        credentialRevision: ConnectedServiceCredentialRevisionV1Schema,
        payload: QualifiedConnectedAccountCredentialPayloadV1Schema,
    }).check(z.refine(content => content.payload.secretRefs === undefined)),
]);
export type MachineSessionSecretGrantContentV1 = z.infer<typeof MachineSessionSecretGrantContentV1Schema>;
type ConnectedServiceContent = Extract<MachineSessionSecretGrantContentV1, { kind: 'connectedService' }>;

const envelopeSchema = z.strictObject({ subject: MachineSessionSecretGrantSubjectV1Schema, content: MachineSessionSecretGrantContentV1Schema });

function encodeEnvelope(subject: MachineSessionSecretGrantSubjectV1, content: MachineSessionSecretGrantContentV1): Uint8Array {
    const admitted = envelopeSchema.safeParse({ subject, content });
    if (!admitted.success || admitted.data.subject.credential.kind !== admitted.data.content.kind) {
        throw new Error('Session grant content does not match its subject');
    }
    return new TextEncoder().encode(JSON.stringify(admitted.data));
}

function decodeEnvelope(plaintext: Uint8Array, subject: MachineSessionSecretGrantSubjectV1): MachineSessionSecretGrantContentV1 | null {
    try {
        const opened = envelopeSchema.safeParse(JSON.parse(new TextDecoder().decode(plaintext)));
        if (!opened.success || opened.data.subject.credential.kind !== opened.data.content.kind
            || machineSecretGrantSubjectKey(opened.data.subject) !== machineSecretGrantSubjectKey(subject)) return null;
        return opened.data.content;
    } catch {
        return null;
    }
}

/** Seals one selected credential to the admitted installation for exactly one Session. */
export async function sealMachineSessionSecretGrantV1(input: Readonly<{
    issuer: MachineSecretGrantIssuerV1;
    subject: MachineSessionSecretGrantSubjectV1;
    installationXWingPublicKey: Uint8Array;
    content: MachineSessionSecretGrantContentV1;
    randomBytes: (length: number) => Uint8Array;
}>): Promise<MachineSessionSecretGrantV1> {
    const plaintext = encodeEnvelope(input.subject, input.content);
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
}>): Promise<MachineSessionSecretGrantContentV1 | null> {
    const parsed = MachineSessionSecretGrantV1Schema.safeParse(input.grant);
    if (!parsed.success || parsed.data.machineId !== input.machineId || parsed.data.installationId !== input.installationId
        || parsed.data.sessionId !== input.sessionId) return null;
    const { sealedContent, ...subject } = parsed.data;
    const plaintext = await openMachineSecretGrantBoxV1({ sealedContent, recipientXWingSeed: input.installationXWingSeed,
        context: machineSecretGrantXWingContextV1(subject, input.issuer) });
    if (!plaintext) return null;
    try {
        return decodeEnvelope(plaintext, subject);
    } finally {
        plaintext.fill(0);
    }
}

function accountRefreshContext(subject: MachineSessionSecretGrantSubjectV1, issuer: MachineSecretGrantIssuerV1): Uint8Array {
    return new TextEncoder().encode(`happier:machine-secret-grant:account-refresh:v1\0${
        JSON.stringify([issuer.homeId, issuer.accountId])}\0${machineSecretGrantSubjectKey(subject)}`);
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
    issuer: MachineSecretGrantIssuerV1;
    subject: MachineSessionSecretGrantSubjectV1;
    accountXWingPublicKey: Uint8Array;
    content: MachineSessionSecretGrantContentV1;
    randomBytes: (length: number) => Uint8Array;
}>): Promise<string> {
    const plaintext = encodeEnvelope(input.subject, requireConnectedService(input.subject, input.content));
    try {
        return await sealMachineSecretGrantBoxV1({ plaintext, recipientXWingPublicKey: input.accountXWingPublicKey,
            context: accountRefreshContext(input.subject, input.issuer), randomBytes: input.randomBytes });
    } finally {
        plaintext.fill(0);
    }
}

/** Trusted-device import read: only an Account X-Wing seed opens it, only under its exact subject. */
export async function openMachineSessionRefreshForAccountV1(input: Readonly<{
    issuer: MachineSecretGrantIssuerV1;
    subject: MachineSessionSecretGrantSubjectV1;
    envelope: string;
    accountXWingSeed: Uint8Array;
}>): Promise<ConnectedServiceContent | null> {
    if (input.subject.credential.kind !== 'connectedService') return null;
    const plaintext = await openMachineSecretGrantBoxV1({ sealedContent: input.envelope, recipientXWingSeed: input.accountXWingSeed,
        context: accountRefreshContext(input.subject, input.issuer) });
    if (!plaintext) return null;
    try {
        const content = decodeEnvelope(plaintext, input.subject);
        return content?.kind === 'connectedService' ? content : null;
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
export const SessionSecretGrantRequestV1Schema = z.discriminatedUnion('operation', [
    z.strictObject({ operation: z.literal('set'), ...sessionTarget, grants: z.array(MachineSessionSecretGrantV1Schema) }),
    z.strictObject({ ...machineBodies[0].shape, proof: MachineInstallationProofV1Schema }),
    z.strictObject({ ...machineBodies[1].shape, proof: MachineInstallationProofV1Schema }),
]);
export type SessionSecretGrantRequestV1 = z.infer<typeof SessionSecretGrantRequestV1Schema>;

export const SessionSecretGrantErrorV1Schema = z.enum(['session_unavailable', 'machine_unavailable', 'grant_invalid', 'grant_missing']);
export const SessionSecretGrantResultV1Schema = z.union([
    z.strictObject({ ok: z.literal(true), grants: z.array(MachineSessionSecretGrantV1Schema) }),
    z.strictObject({ ok: z.literal(false), error: SessionSecretGrantErrorV1Schema }),
]);
export type SessionSecretGrantResultV1 = z.infer<typeof SessionSecretGrantResultV1Schema>;

/** A pending refreshed credential for the trusted device to import into the Account copy. */
export const SessionRefreshImportV1Schema = z.strictObject({ subject: MachineSessionSecretGrantSubjectV1Schema,
    accountRefreshEnvelope: z.string().check(z.minLength(1)) });
export type SessionRefreshImportV1 = z.infer<typeof SessionRefreshImportV1Schema>;

export function computeSessionSecretGrantRequestDigestV1(body: SessionSecretGrantMachineBodyV1): string {
    return computeCanonicalDomainSeparatedDigest('happier-session-secret-grant-v1', [createCanonicalJsonSigningInput(body)]);
}
