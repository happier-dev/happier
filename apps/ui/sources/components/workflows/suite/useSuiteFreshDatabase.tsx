import * as React from 'react';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { trySetSuiteTestData, type SuiteTestData, type SuiteTestDataWriteResult } from '@/sync/domains/workflows/workflowSuiteStartingState';
import { t } from '@/text';

import { SuiteAppStepField } from './SuiteAppStepField';
import { showSuiteServiceSheet } from './SuitePickSheet';
import type { SuiteSheetProps } from './SuiteSheet';
import { asksForApp, dataRefusal, readEarlyServiceSteps } from './suiteStartingStatePresentation';

/** What every sheet for a run's own database shares: whether the suite can take one, which service is the app that gets it, and saving it. */
export function useSuiteFreshDatabase({ draftStore, onChange, onClose, recording, sources, testID }: SuiteSheetProps, probe: (draft: WorkflowEditorDraft) => SuiteTestDataWriteResult) {
    const [refused] = React.useState(() => probe(draftStore.get()));
    // Of several services only the person knows which one is the app.
    const [appSteps] = React.useState(() => asksForApp(refused) ? readEarlyServiceSteps(draftStore.get()).map(step => step.id) : null);
    const [appStepId, setAppStepId] = React.useState<string | null>(null);
    const [failure, setFailure] = React.useState<string | null>(null);
    const reason = appSteps === null ? dataRefusal(refused) : null;
    const addApp = () => { onClose(); showSuiteServiceSheet({ draftStore, onChange, sources, recording, testID: `${testID}-app` }, 'beforeAll'); };
    return {
        refusal: reason === null ? null : <SurfaceStateCard testID={`${testID}-refused`} kind="empty" size="line" title={reason}
            {...(refused.kind === 'unavailable' && refused.reason === 'missing_app_launch' ? { action: { label: t('workflowSuites.start.newService'), onPress: addApp } } : {})} />,
        appField: appSteps === null ? null : <SuiteAppStepField testID={`${testID}-app-step`} draftStore={draftStore} stepIds={appSteps} selectedId={appStepId} onSelect={setAppStepId} />,
        answered: appSteps === null || appStepId !== null,
        failure,
        apply: (data: SuiteTestData) => {
            const next = trySetSuiteTestData(draftStore.get(), data, { ...sources?.context, ...(appStepId === null ? {} : { appStepId }) });
            setFailure(dataRefusal(next));
            if (next.kind !== 'updated') return;
            onChange(next.draft);
            onClose();
        },
    };
}
