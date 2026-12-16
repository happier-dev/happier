import {
    formatSharedSavedSecretRefV1,
    ProtocolDeploymentSecretBindingSourceV1Schema,
    ProtocolDeploymentVariableBindingV1Schema,
    type EnvironmentVariableBindingV1,
} from '@happier-dev/plugin-sdk/protocol';

/** Current variable content, including its opaque reference, through the strict binding owner. */
export function createDeploymentVariableBindingV1(input: Readonly<Pick<EnvironmentVariableBindingV1, 'name' | 'phase' | 'source'> & {
    grantRef?: string;
}>): EnvironmentVariableBindingV1 {
    return ProtocolDeploymentVariableBindingV1Schema.parse({ purpose: 'variable', ...input,
        grantRef: input.grantRef ?? crypto.randomUUID() });
}

/** Current producer-built opaque binding fixture; consumers never reconstruct the Saved Secret namespace. */
export function createDeploymentSecretVariableBindingV1(input: Readonly<{
    name: string; phase: 'build' | 'runtime'; resourceId: string; resourceRevision: number;
    grantRef?: string;
}>): Omit<EnvironmentVariableBindingV1, 'source'> & {
    source: Extract<EnvironmentVariableBindingV1['source'], { kind: 'secret' }>;
} {
    const source = ProtocolDeploymentSecretBindingSourceV1Schema.parse({ kind: 'secret',
        ref: formatSharedSavedSecretRefV1(input.resourceId), resourceRevision: input.resourceRevision });
    const binding = createDeploymentVariableBindingV1({ name: input.name, phase: input.phase,
        ...(input.grantRef === undefined ? {} : { grantRef: input.grantRef }), source });
    return { ...binding, source };
}
