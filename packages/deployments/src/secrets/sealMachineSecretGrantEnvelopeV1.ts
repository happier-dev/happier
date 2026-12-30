import type { EnvironmentSecretBindingV1, EnvironmentVariableBindingV1 } from '@happier-dev/deployments/contracts/v1';
import type { MachineSecretGrantSubjectV1, MachineSecretGrantV1Schema } from '@happier-dev/protocol/deployments/machineSecretGrantV1';

type GrantContent = Readonly<{ kind: 'secret'; value: string }>
    | Readonly<{ kind: 'environmentValues'; binding: Pick<EnvironmentVariableBindingV1,
        'purpose' | 'phase' | 'name' | 'grantRef'>; definition: Exclude<EnvironmentSecretBindingV1['source'], { kind: 'secret' }> }>
    | Readonly<{ kind: 'connectorToken'; token: string }>;

/** The installation envelope has one wire author; hosts supply their crypto adapter. */
export async function sealMachineSecretGrantEnvelopeV1(input: Readonly<{
    subject: MachineSecretGrantSubjectV1;
    content: GrantContent;
    environmentProof?: string;
    seal(plaintext: Uint8Array): Promise<string>;
}>): Promise<ReturnType<typeof MachineSecretGrantV1Schema.parse>> {
    const plaintext = new TextEncoder().encode(JSON.stringify({ subject: input.subject, content: input.content,
        environmentProof: input.environmentProof }));
    try { return { ...input.subject, sealedContent: await input.seal(plaintext) }; }
    finally { plaintext.fill(0); }
}
