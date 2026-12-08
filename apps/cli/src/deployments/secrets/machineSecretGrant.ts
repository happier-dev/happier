import { randomBytes } from 'node:crypto';
import { z } from 'zod/mini';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { sealMachineSecretGrantEnvelopeV1 } from '@happier-dev/deployments';
import { DeploymentNonSecretVariableBindingSourceV1Schema, EnvironmentVariableBindingV1Schema } from '@happier-dev/deployments/contracts/v1';
import { MachineSecretGrantSubjectV1Schema, MachineSecretGrantStoredReadV1Schema, MachineSecretGrantSubjectStoredReadV1Schema, machineSecretGrantSubjectKey, machineSecretGrantXWingContextV1, openMachineSecretGrantBoxV1, sealMachineSecretGrantBoxV1, type MachineConnectorSecretGrantSubjectV1, type MachineSecretGrantSubjectV1, type MachineSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';

const contentSchema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('secret'), value: z.string() }),
    z.strictObject({ kind: z.literal('environmentValues'), binding: z.strictObject({ purpose: z.literal('variable'),
        phase: EnvironmentVariableBindingV1Schema.shape.phase, name: EnvironmentVariableBindingV1Schema.shape.name,
        grantRef: EnvironmentVariableBindingV1Schema.shape.grantRef }), definition: DeploymentNonSecretVariableBindingSourceV1Schema }),
    z.strictObject({ kind: z.literal('connectorToken'), token: z.string().check(z.minLength(1)) }),
]);
export type MachineSecretGrantContentV1 = z.infer<typeof contentSchema>;
const envelopeSchema = z.strictObject({ subject: MachineSecretGrantSubjectV1Schema, content: contentSchema });
const legacyEnvelopeSchema = z.strictObject({
    subject: MachineSecretGrantSubjectStoredReadV1Schema,
    content: z.strictObject({ kind: z.literal('environmentValues'), definition: DeploymentNonSecretVariableBindingSourceV1Schema }),
}).check(z.refine(value => value.subject.kind === 'environmentValues' && 'name' in value.subject.binding));
const storedEnvelopeSchema = z.union([envelopeSchema, legacyEnvelopeSchema]);
export type MachineSecretGrantReadContentV1 = MachineSecretGrantContentV1
    | Readonly<{ kind: 'environmentValues'; binding: Readonly<{ purpose: 'variable'; phase: 'runtime' | 'build'; name: string }>;
        definition: z.infer<typeof DeploymentNonSecretVariableBindingSourceV1Schema> }>;


type SealInput<Subject, Content> = Readonly<{
    subject: Subject;
    /** The installation's independent X-Wing recipient key, as registered on its Machine. */
    installationXWingPublicKey: Uint8Array;
    content: Content;
}>;

/** Seals with X-Wing purpose `machine-secret-grant`, bound to the exact subject; the classical box is never written. */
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
    return await sealMachineSecretGrantEnvelopeV1({ ...admitted.data, seal: plaintext => sealMachineSecretGrantBoxV1({
        plaintext, recipientXWingPublicKey: input.installationXWingPublicKey,
        context: machineSecretGrantXWingContextV1(admitted.data.subject), randomBytes: length => new Uint8Array(randomBytes(length)),
    }) });
}

/** The exact subject is authenticated by the X-Wing context and again inside the sealed plaintext. */
export async function openMachineSecretGrant(input: Readonly<{
    grant: MachineSecretGrantV1;
    machineId: string;
    installationId: string;
    /** The installation's durably held X-Wing seed; never the Ed25519 signing seed. */
    installationXWingSeed: Uint8Array;
}>): Promise<MachineSecretGrantReadContentV1 | null> {
    let plaintext: Uint8Array | null = null;
    try {
        const parsed = MachineSecretGrantStoredReadV1Schema.safeParse(input.grant);
        if (!parsed.success || parsed.data.machineId !== input.machineId || parsed.data.installationId !== input.installationId) return null;
        plaintext = await openMachineSecretGrantBoxV1({ sealedContent: parsed.data.sealedContent,
            recipientXWingSeed: input.installationXWingSeed, context: machineSecretGrantXWingContextV1(parsed.data) });
        if (!plaintext) return null;
        const decoded: unknown = JSON.parse(new TextDecoder().decode(plaintext));
        const opened = storedEnvelopeSchema.safeParse(decoded);
        if (!opened.success || machineSecretGrantSubjectKey(opened.data.subject) !== machineSecretGrantSubjectKey(parsed.data)
            || opened.data.subject.kind !== opened.data.content.kind) return null;
        if (opened.data.content.kind === 'environmentValues' && !('binding' in opened.data.content)) {
            if (opened.data.subject.kind !== 'environmentValues' || !('name' in opened.data.subject.binding)) return null;
            return { ...opened.data.content, binding: opened.data.subject.binding };
        }
        return opened.data.content;
    } catch {
        // Neither parser errors nor authenticated private plaintext are outward diagnostics.
        return null;
    } finally {
        plaintext?.fill(0);
    }
}
