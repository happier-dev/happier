import { TriageSourceCredentialInputsV1 } from '@happier-dev/triage-protocol/v1';

import { t } from '@/text';

/** Source transitions carry references. A declared value label, when present, takes precedence over this fallback. */
export function readSourceTaskTransitionOperandFormatter(pluginId: string, input: unknown) {
    const transition = TriageSourceCredentialInputsV1.transition.safeParse(input);
    if (!transition.success || transition.data.instance.instance.source.pluginId !== pluginId) return undefined;
    return (path: string) => path === 'localRef.entryId' || path === 'transitionId'
        ? t('approvals.referenceNameUnavailable') : null;
}
