import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import * as React from 'react';

import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { readSuitePage, setSuiteSignIn, type SuitePage } from '@/sync/domains/workflows/workflowSuiteStartingState';
import { t } from '@/text';

import { useWorkflowEditorSelector } from '../editor/workflowEditorDraftStore';
import type { SuiteSheetTarget } from './SuiteSheet';
import type { SuiteSignInChoice } from './suiteStartingStateSources';

const reasonOf = (failure: ActionExecuteFailure) => presentActionExecutionFailure(failure).reason;
const readPageJson = (draft: Parameters<typeof readSuitePage>[0]) => JSON.stringify(readSuitePage(draft));

export type SuiteSignInImport = Readonly<{
    running: boolean;
    /** Null while no address of the app is known, so there is no page to open. */
    start: ((profile: SuiteSignInChoice) => void) | null;
}>;

/** "Import sign-ins…": the app's page opens with the profile, its sheet brings the sign-ins in, and the suite keeps that profile; closed without an import, nothing changes. */
export function useSuiteSignInImport({ draftStore, onChange, sources }: SuiteSheetTarget, readyUrl: string | null): SuiteSignInImport {
    const [running, setRunning] = React.useState(false);
    const pageJson = useWorkflowEditorSelector(draftStore, readPageJson);
    const page = React.useMemo((): SuitePage | null => (JSON.parse(pageJson) as SuitePage | null)
        ?? (readyUrl === null ? null : { platform: 'web', target: { kind: 'externalUrl', targetId: 'suite-sign-ins', url: readyUrl } }), [pageJson, readyUrl]);
    const here = React.useRef(true);
    React.useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
    const choose = useEventCallback((profileId: string) => {
        const draft = draftStore.get();
        const next = setSuiteSignIn(draft, profileId);
        if (next !== draft) onChange(next);
    });
    const importInto = sources?.importSignIns;
    const start = React.useMemo(() => {
        if (!importInto || page === null) return null;
        const run = async (profile: SuiteSignInChoice): Promise<void> => {
            setRunning(true);
            const result = await importInto({ ...page, profile }).catch(() => null);
            if (!here.current) return;
            setRunning(false);
            const leftOpen = result?.cleanupFailure && t('workflowSuites.start.importLeftOpen', { reason: reasonOf(result.cleanupFailure) });
            if (result?.kind === 'selected') choose(result.profileId);
            if (result && result.kind !== 'unavailable') {
                if (leftOpen) void Modal.alertAsync(t('browserShell.loginImport.title'), leftOpen);
                return;
            }
            const again = await Modal.confirm(t('browserShell.loginImport.failedTitle'), [result ? reasonOf(result.failure) : t('common.requestFailed'), leftOpen].filter(Boolean).join('\n\n'), { confirmText: t('common.retry') });
            if (again && here.current) await run(profile);
        };
        return (profile: SuiteSignInChoice) => void run(profile);
    }, [choose, importInto, page]);
    return { running, start };
}
