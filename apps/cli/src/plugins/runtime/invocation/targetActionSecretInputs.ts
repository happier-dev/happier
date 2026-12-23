import { readActionSecretInputPaths } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import type { PluginActionContributionV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';

/** Every operand a declaration keeps out of approvals and diagnostics: its listed paths and its secret form fields. */
export function readTargetActionSecretInputs(declaration: PluginActionContributionV2, hostPaths: readonly string[] = []) {
    const labels = Object.fromEntries((declaration.inputHints?.fields ?? [])
        .filter(field => field.widget === 'secret')
        .map(field => [field.path, resolvePluginLocalizedStringV2Text(field.title)]));
    return {
        secretInputPaths: [...readActionSecretInputPaths(declaration, {}, { includeInactive: true }), ...hostPaths],
        ...(Object.keys(labels).length ? { secretInputLabels: labels } : {}),
    };
}
