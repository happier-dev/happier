import { composeInterpolationReferences } from '@happier-dev/deployments';

export { composeInterpolationReferences as interpolationReferences, composeSourceVariables as nativeComposeSourceVariables,
    type ComposeSourceVariables as NativeComposeSourceVariables } from '@happier-dev/deployments';

/** Inspect references, not values: a conditional or empty secret remains a secret input. */
export function nativeComposeReferencesAnyVariable(value: unknown, names: ReadonlySet<string>): boolean {
    if (typeof value !== 'string') return false;
    for (const { name } of composeInterpolationReferences(value)) if (names.has(name)) return true;
    return false;
}
