import * as React from 'react';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { PageLoadingRows } from '@/components/ui/layout/PageLoadingRows';
import { openOrdinaryNewSessionSeed } from '@/components/sessions/new/newSessionSeedNavigation';
import { sendNoteToLead } from '@/components/sessions/work/sendNoteToLead';
import { Modal } from '@/modal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { ExperimentMessageField, type ExperimentMessageFieldHandle } from './ExperimentMessageField';
import { writeExperimentReadingLine } from './experimentCopy';
import { readExperimentMeasurement } from './experimentStartInputs';
import { writeExperimentKeepInputs } from './experimentKeepInputs';
import { ExperimentPage } from './ExperimentPage';
import { useExperimentRunView } from './useExperimentRunView';

/**
 * The page of one experiment over its Workflow Run. Control, title and spending come from the Run screen, whose own
 * page is `steps`; what a person says goes to the Session the experiment came from, which goes on with it.
 */
export function ExperimentRunPage(props: Readonly<{
    run: WorkflowRunSummaryV1;
    accountLifetime: ServerAccountScopeLifetime;
    title: string;
    maxTries: number | null;
    spending?: string;
    steps: React.ReactNode;
    /** What the Run was started with. */
    inputs: Readonly<Record<string, JsonValue>>;
    /** Starts this Run's Workflow again with other inputs and opens it. */
    onMeasure?: (inputs: Readonly<Record<string, JsonValue>>) => void;
    /** What the start of that says: on its way, waiting for an approval, or why it was refused. */
    startStatus?: React.ReactNode;
    initialOpenId?: string;
    onOpenSession: (sessionId: string) => void;
    onOpenCommit: (sessionId: string, revision: string) => void;
    onBack: () => void;
    onOpenExperiments?: () => void;
    onPause?: () => void;
    onResume?: () => void;
    onStop?: () => void;
}>) {
    const { run, accountLifetime, title, maxTries, spending, inputs, onMeasure, startStatus, onOpenSession, onOpenCommit, ...page } = props;
    const { view, experiment, failure } = useExperimentRunView({ run, accountLifetime, title, maxTries, spending });
    const sessionId = run.origin.originSessionId;
    const field = React.useRef<ExperimentMessageFieldHandle>(null);
    const [sending, setSending] = React.useState(false);
    const send = (message: string) => {
        if (sessionId === undefined || sending) return;
        setSending(true);
        fireAndForget(sendNoteToLead({ sessionId, serverId: accountLifetime.scope.serverId, expectedAccountId: accountLifetime.scope.accountId, unconfirmedTitle: t('experiments.messageUnconfirmed'), message }).then((failure) => {
            if (failure === null) onOpenSession(sessionId);
            else Modal.alert(failure.title, failure.message);
        }).finally(() => setSending(false)), { tag: 'ExperimentRunPage.hand' });
    };
    const hand = (message: 'keep' | 'review' | 'keepAnyway', id: string | null) => {
        const item = view?.tries.find((candidate) => candidate.id === id);
        if (item) send(t(`experiments.messages.${message}`, { title, version: t('experiments.messageVersion', { name: item.name, revision: item.revision ?? null }) }));
    };
    const measurement = readExperimentMeasurement(inputs);
    /** The Session the experiment came from repairs its measurement; one that a person started asks a new one, in the same place. */
    const repair = (problem: string, asked: NonNullable<typeof measurement>) => {
        const message = t('experiments.repairRequest', { title: view?.title ?? title, problem, command: asked.command, prints: writeExperimentReadingLine(asked.asked) });
        if (sessionId !== undefined) return send(message);
        fireAndForget(openOrdinaryNewSessionSeed({ scope: accountLifetime.scope, isCurrent: () => accountLifetime.isCurrent(),
            seed: { prompt: message, ...(run.where ? { placement: { kind: 'exactTarget', serverId: accountLifetime.scope.serverId, machineId: run.where.machineId, directory: run.where.directory } } : {}) } }), { tag: 'ExperimentRunPage.repair' });
    };
    const problem = view?.before.problem;
    const begin = (message: 'messageDifferently' | 'messageDontTry') => (id: string) => {
        const item = view?.tries.find((candidate) => candidate.id === id);
        if (item) field.current?.begin(t(`experiments.${message}`, { name: item.name }));
    };
    /** Keep it: this version is measured once more, in a Run of its own that says whether it holds. */
    const keep = (id: string | null) => {
        const next = id === null || view === null || experiment === null ? null : writeExperimentKeepInputs(experiment, view, id, inputs, t('experiments.before'));
        if (next) onMeasure?.(next);
    };
    const keepAnyway = (id: string) => hand(view?.tries.find((candidate) => candidate.id === id)?.outcome === 'broke' ? 'keepAnyway' : 'keep', id);
    const fellId = view?.tries.find((item) => item.outcome === 'not_confirmed')?.id ?? null;

    // Until every try is read there is nothing true to draw. When that fails, the Run's own page says why.
    if (view === null) return failure === null ? <PageLoadingRows testID="experiment-loading" /> : <>{props.steps}</>;
    return (
        <ExperimentPage {...page} view={view} onOpenSession={sessionId === undefined ? undefined : () => onOpenSession(sessionId)}
            {...(onMeasure === undefined ? {} : { onKeep: () => keep(view.bestId), onKeepVersion: keep, onMeasureAgain: () => keep(fellId), onMeasureToday: () => onMeasure(inputs) })}
            {...(problem === undefined || measurement === null ? {} : { onRepair: () => repair(problem, measurement) })}
            {...(sessionId === undefined ? { messageField: startStatus } : {
                messageField: <>{startStatus}<ExperimentMessageField ref={field} runId={run.id} sessionId={sessionId} accountLifetime={accountLifetime}
                    placeholder={view.end === null ? t('experiments.sayNext') : t('experiments.sayAfter')} /></>,
                onReview: () => hand('review', view.bestId),
                onKeepAnyway: keepAnyway,
                onSeeChange: (revision: string) => onOpenCommit(sessionId, revision),
                onTryDifferently: begin('messageDifferently'),
                onDontTryAgain: begin('messageDontTry'),
            })} />
    );
}
