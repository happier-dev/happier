import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod/mini';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { sealMachineSecretGrantEnvelopeV1 } from '@happier-dev/deployments';
import { DeploymentNonSecretVariableBindingSourceV1Schema, EnvironmentVariableBindingV1Schema } from '@happier-dev/deployments/contracts/v1';
import { MachineSecretGrantSubjectV1Schema, MachineSecretGrantStoredReadV1Schema, encodeEnvironmentMachineSecretGrantEnvelope,
    machineSecretGrantXWingContextV1, machineSecretGrantSubjectKey, openMachineSecretGrantBoxV1,
    readEnvironmentMachineSecretGrantEnvelope, sealMachineSecretGrantBoxV1, type MachineSecretGrantIssuerV1,
    type MachineConnectorSecretGrantSubjectV1, type MachineSecretGrantSubjectV1, type MachineSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createDeploymentSecretsSavedForRefusalV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import type { EnvironmentSecretAnchorV1 } from '@happier-dev/protocol/deployments/environmentSecretAnchorV1';

const contentSchema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('secret'), value: z.string() }),
    z.strictObject({ kind: z.literal('environmentValues'), binding: z.strictObject({ purpose: z.literal('variable'),
        phase: EnvironmentVariableBindingV1Schema.shape.phase, name: EnvironmentVariableBindingV1Schema.shape.name,
        grantRef: EnvironmentVariableBindingV1Schema.shape.grantRef }), definition: DeploymentNonSecretVariableBindingSourceV1Schema }),
    z.strictObject({ kind: z.literal('connectorToken'), token: z.string().check(z.minLength(1)) }),
]);
export type MachineSecretGrantContentV1 = z.infer<typeof contentSchema>;
const envelopeSchema = z.strictObject({ subject: MachineSecretGrantSubjectV1Schema, content: contentSchema,
    environmentProof: z.optional(z.string().check(z.regex(/^[a-f0-9]{64}$/u))) });

function deriveEnvironmentGrantProof(anchor: EnvironmentSecretAnchorV1, subjectKey: string): Buffer {
    return createHmac('sha256', anchor.value).update('happier:environment-secret-grant:v1\0').update(subjectKey).digest();
}

type SealInput<Subject, Content> = Readonly<{
    issuer: MachineSecretGrantIssuerV1;
    /** The mark of the encrypted Environment content this is saved with. */
    secretMark?: string;
    environmentAnchor?: EnvironmentSecretAnchorV1;
    subject: Subject;
    /** The installation's independent X-Wing recipient key, as registered on its Machine. */
    installationXWingPublicKey: Uint8Array;
    content: Content;
}>;

/** Seals with X-Wing purpose `machine-secret-grant`, bound to the exact subject and authenticated issuer. */
export async function sealMachineSecretGrant(input: SealInput<MachineConnectorSecretGrantSubjectV1,
    Extract<MachineSecretGrantContentV1, { kind: 'connectorToken' }>>,
): Promise<Extract<Awaited<ReturnType<typeof sealMachineSecretGrantEnvelopeV1>>, { kind: 'connectorToken' }>>;
export async function sealMachineSecretGrant(input: SealInput<MachineSecretGrantSubjectV1, MachineSecretGrantContentV1>,
): Promise<Awaited<ReturnType<typeof sealMachineSecretGrantEnvelopeV1>>>;
export async function sealMachineSecretGrant(input: SealInput<MachineSecretGrantSubjectV1, MachineSecretGrantContentV1>,
): Promise<MachineSecretGrantV1> {
    const admitted = envelopeSchema.safeParse({ subject: input.subject, content: input.content });
    if (!admitted.success || admitted.data.subject.kind !== admitted.data.content.kind) {
        throw new PluginError({ code: 'secret_missing', message: 'Installation grant subject is unavailable' });
    }
    const proof = input.environmentAnchor && deriveEnvironmentGrantProof(input.environmentAnchor, machineSecretGrantSubjectKey(admitted.data.subject));
    const version = proof ? 3 : 2;
    const environmentProof = proof?.toString('hex');
    proof?.fill(0);
    return await sealMachineSecretGrantEnvelopeV1({ ...admitted.data, environmentProof, seal: async plaintext => encodeEnvironmentMachineSecretGrantEnvelope({
        v: version, issuer: input.issuer, ...(input.secretMark ? { secretMark: input.secretMark } : {}), ciphertext: await sealMachineSecretGrantBoxV1({
            plaintext, recipientXWingPublicKey: input.installationXWingPublicKey,
            context: machineSecretGrantXWingContextV1(admitted.data.subject, input.issuer, input.secretMark, version),
            randomBytes: length => new Uint8Array(randomBytes(length)),
        }),
    }) });
}

/** The issuer comes from the admitted grant metadata; the exact subject is also authenticated inside the ciphertext. */
export async function openMachineSecretGrant(input: Readonly<{
    grant: MachineSecretGrantV1;
    machineId: string;
    installationId: string;
    /** The installation's durably held X-Wing seed; never the Ed25519 signing seed. */
    installationXWingSeed: Uint8Array;
    requiredGrantAnchor?: EnvironmentSecretAnchorV1;
}>): Promise<MachineSecretGrantContentV1 | null> {
    const parsed = MachineSecretGrantStoredReadV1Schema.safeParse(input.grant);
    if (!parsed.success || parsed.data.machineId !== input.machineId || parsed.data.installationId !== input.installationId) return null;
    const envelope = readEnvironmentMachineSecretGrantEnvelope(parsed.data.sealedContent);
    if (!envelope) {
        if (input.requiredGrantAnchor) throw createActionExecuteFailureError(createDeploymentSecretsSavedForRefusalV1('variables'));
        if (isSubjectOnlyGrant(parsed.data.sealedContent)) throw new PluginError({
            code: 'client_required', message: 'Save the grant again from a trusted device',
            failureCause: { phase: 'deployment.secrets.regrant', errorClass: 'Error', errorCode: 'client_required', httpStatus: null },
        });
        return null;
    }
    const subjectKey = machineSecretGrantSubjectKey(parsed.data);
    let plaintext: Uint8Array | null = null;
    let opened: z.infer<typeof envelopeSchema> | undefined;
    try {
        plaintext = await openMachineSecretGrantBoxV1({ sealedContent: envelope.ciphertext,
            recipientXWingSeed: input.installationXWingSeed,
            context: machineSecretGrantXWingContextV1(parsed.data, envelope.issuer, envelope.secretMark, envelope.v) });
        if (plaintext) {
            const decoded = envelopeSchema.safeParse(JSON.parse(new TextDecoder().decode(plaintext)));
            if (decoded.success && machineSecretGrantSubjectKey(decoded.data.subject) === subjectKey
                && decoded.data.subject.kind === decoded.data.content.kind) opened = decoded.data;
        }
    } catch {
        // Neither parser errors nor authenticated private plaintext are outward diagnostics.
    } finally {
        plaintext?.fill(0);
    }
    if (input.requiredGrantAnchor) {
        const expected = deriveEnvironmentGrantProof(input.requiredGrantAnchor, subjectKey);
        const proof = opened?.environmentProof && Buffer.from(opened.environmentProof, 'hex');
        const matches = proof && timingSafeEqual(proof, expected);
        expected.fill(0);
        if (proof) proof.fill(0);
        if (!matches) throw createActionExecuteFailureError(createDeploymentSecretsSavedForRefusalV1('variables'));
    }
    return opened?.content ?? null;
}

function isSubjectOnlyGrant(sealedContent: string): boolean {
    try { return decodeBase64(sealedContent)[0] === ENCRYPTED_DATA_KEY_OTHER_TAG; }
    catch { return false; }
}
