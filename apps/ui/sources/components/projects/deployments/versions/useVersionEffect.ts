import * as React from 'react';

import { t } from '@/text';

import type { DeploymentVersionEffectResult } from './deploymentVersionViews';

/** The line a person reads after a press that didn't go through at once. */
export type VersionEffectNote = Readonly<{ tone: 'waits' | 'refused'; text: string; approvalId?: string }>;

export function versionEffectNote(result: DeploymentVersionEffectResult, environmentName: string,
    changedMeanwhile: string = t('visitorVersions.changedMeanwhile')): VersionEffectNote | null {
    switch (result.status) {
        case 'done': return null;
        case 'approval': return { tone: 'waits', text: t('visitorVersions.asksFirst'), approvalId: result.approvalId };
        case 'changedMeanwhile': return { tone: 'refused', text: changedMeanwhile };
        case 'answerLost': return { tone: 'refused', text: t('visitorVersions.answerLost') };
        case 'failed': return { tone: 'refused', text: t('visitorVersions.failed') };
        // The start window says it beside the filter, with the ways to go on.
        case 'refused': return result.reason === 'countedFilterRequiresPlaintext' ? null : { tone: 'refused', text: result.reason === 'noRight'
            ? `${t('visitorVersions.noRight', { environment: environmentName })} ${t('visitorVersions.noRightNothing')}`
            : result.reason === 'testRunning' ? t('visitorVersions.testDecides', { environment: environmentName })
            : result.reason === 'writesPending' ? t('visitorVersions.writesPending')
            : result.reason === 'numbersAway' ? t('visitorVersions.numbersAway')
                : t('visitorVersions.unavailable') };
    }
}

/** One press at a time, and what came of the last one. A page that keeps unsaved words says so itself after a conflict. */
export function useVersionEffect(environmentName: string, changedMeanwhile?: string) {
    const [busy, setBusy] = React.useState<string | null>(null);
    const [note, setNote] = React.useState<VersionEffectNote | null>(null);
    const mounted = React.useRef(true);
    const busyRef = React.useRef(false);
    React.useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);
    const run = React.useCallback(async (id: string, effect: () => Promise<DeploymentVersionEffectResult>): Promise<DeploymentVersionEffectResult | null> => {
        if (busyRef.current) return null;
        busyRef.current = true;
        setBusy(id);
        setNote(null);
        try {
            const result = await effect();
            if (mounted.current) setNote(versionEffectNote(result, environmentName, changedMeanwhile));
            return result;
        } finally {
            busyRef.current = false;
            if (mounted.current) setBusy(null);
        }
    }, [changedMeanwhile, environmentName]);
    return { busy, note, run, setNote };
}
