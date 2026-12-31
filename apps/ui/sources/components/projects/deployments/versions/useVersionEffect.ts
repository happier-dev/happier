import * as React from 'react';

import { t } from '@/text';

import { readDeploymentVersionRefusal } from './deploymentVersionActionResult';
import type { DeploymentVersionEffectResult, DeploymentVersionRefusal } from './deploymentVersionViews';

/** The line a person reads after a press that didn't go through at once. */
export type VersionEffectNote = Readonly<{ tone: 'waits' | 'refused'; text: string; approvalId?: string }>;

function describeRefusal(reason: DeploymentVersionRefusal, environment?: string): string {
    switch (reason) {
        case 'noRight': return environment === undefined ? t('visitorVersions.failed') : `${t('visitorVersions.noRight', { environment })} ${t('visitorVersions.noRightNothing')}`;
        case 'testRunning': return environment === undefined ? t('visitorVersions.failed') : t('visitorVersions.testDecides', { environment });
        case 'stepCheckAway': return environment === undefined ? t('visitorVersions.failed') : t('visitorVersions.stepCheckAway', { environment });
        case 'writesPending': return t('visitorVersions.writesPending');
        case 'numbersAway': return t('visitorVersions.numbersAway');
        case 'unavailable': return t('visitorVersions.unavailable');
    }
}

/** The same words for a change that was asked for somewhere else, from the Home's own answer. */
export function describeVersionFailure(code: string, environmentName?: string): string {
    const reason = readDeploymentVersionRefusal(code);
    return reason ? describeRefusal(reason, environmentName) : t('visitorVersions.failed');
}

export function versionEffectNote(result: DeploymentVersionEffectResult, environmentName: string,
    changedMeanwhile: string = t('visitorVersions.changedMeanwhile')): VersionEffectNote | null {
    switch (result.status) {
        case 'done': return null;
        case 'approval': return { tone: 'waits', text: t('visitorVersions.asksFirst'), approvalId: result.approvalId };
        case 'changedMeanwhile': return { tone: 'refused', text: changedMeanwhile };
        case 'answerLost': return { tone: 'refused', text: t('visitorVersions.answerLost') };
        case 'failed': return { tone: 'refused', text: t('visitorVersions.failed') };
        // The start window says it beside the filter, with the ways to go on.
        case 'refused': return result.reason === 'countedFilterRequiresPlaintext' ? null : { tone: 'refused', text: describeRefusal(result.reason, environmentName) };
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
