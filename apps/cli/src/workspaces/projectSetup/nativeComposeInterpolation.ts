import { composeInterpolationReferences } from '@happier-dev/protocol/deployments/composeInterpolationV1';

export { composeInterpolationReferences as interpolationReferences };
export { composeSourceVariables as nativeComposeSourceVariables,
    type ComposeSourceVariables as NativeComposeSourceVariables } from '@happier-dev/deployments/configuration/composeSourceVariables';

/** Inspect references, not values: a conditional or empty secret remains a secret input. */
export function nativeComposeReferencesAnyVariable(value: unknown, names: ReadonlySet<string>): boolean {
    if (typeof value !== 'string') return false;
    for (const { name } of composeInterpolationReferences(value)) if (names.has(name)) return true;
    return false;
}
