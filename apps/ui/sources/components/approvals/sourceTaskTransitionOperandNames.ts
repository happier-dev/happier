import { TriageSourceCredentialInputsV1 } from '@happier-dev/triage-protocol/v1';

import { t } from '@/text';

/** The request names its item by the source's own designation ("ENG-12"), else by its reference; a state it can't name is unknown beside its reference. */
export function readSourceTaskTransitionOperandFormatter(pluginId: string, input: unknown) {
    const transition = TriageSourceCredentialInputsV1.transition.safeParse(input);
    if (!transition.success || transition.data.instance.instance.source.pluginId !== pluginId) return undefined;
    const designation = transition.data.lastKnownLocator?.displayPath ?? null;
    return (path: string, value: unknown) => path === 'localRef.entryId' ? designation
        : path === 'transitionId' ? `${t('common.unknown')} (${String(value)})` : null;
}
