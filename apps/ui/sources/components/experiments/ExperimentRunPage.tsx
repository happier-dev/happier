import * as React from 'react';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';

import { NavigationTitleChromeProvider } from '@/components/ui/layout/navigationTitleChrome';
import { PageLoadingRows } from '@/components/ui/layout/PageLoadingRows';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { openOrdinaryNewSessionSeed } from '@/components/sessions/new/newSessionSeedNavigation';
import { sendNoteToLead } from '@/components/sessions/work/sendNoteToLead';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useWorkspaceRefs } from '@/sync/domains/state/storage';
import type { ExperimentVisitorStop } from '@/sync/domains/workflows/experimentVisitorRows';
import { readExperimentGoodEnough, withExperimentTarget } from '@/sync/domains/workflows/experimentUpdates';
import { resolveWorkflowProjectWorkspaceRefId } from '@/sync/domains/workflows/workflowProjectTarget';
import { useSessionSelector } from '@/sync/store/hooks';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { ExperimentMessageField, type ExperimentMessageFieldHandle } from './ExperimentMessageField';
import { capitalizeExperimentWords, describeExperimentAgent, describeExperimentTime, writeExperimentReadingLine } from './experimentCopy';
import { readExperimentMeasurement, readExperimentRunMovedFrom } from './experimentStartInputs';
import { writeExperimentKeepInputs } from './experimentKeepInputs';
import { ExperimentRunMovedNote } from './ExperimentMovedNote';
import { ExperimentPage } from './ExperimentPage';
import { listExperimentOpenTries, readExperimentNextOrder, withNextExperimentTarget } from './experimentView';
import { useExperimentAnswer } from './useExperimentAnswer';
import { useExperimentGoBack, withServedVersion } from './useExperimentGoBack';
import { useExperimentVisitorAnswer } from './useExperimentVisitorAnswer';
import { useExperimentReviews, type ExperimentReviewHref } from './useExperimentReviews';
import { useExperimentRunView } from './useExperimentRunView';
import { useExperimentUpdates } from './useExperimentUpdates';

/**
 * The page of one experiment over its Workflow Run. Control, title and spending come from the Run screen, whose own
 * page is `steps`; what a person says goes to the Session the experiment came from, which goes on with it.
 */
export function ExperimentRunPage(props: Readonly<{
    run: WorkflowRunSummaryV1;
    accountLifetime: ServerAccountScopeLifetime;
    title: string;
    definition: WorkflowDefinitionV1 | null;
    maxTries: number | null;
    spending?: string;
    originalCommittedRevision?: string | undefined;
    /** The Run's own page, which stands alone when the tries can't be read. */
    steps: React.ReactNode;
    stepsUnderTitle: (lead?: React.ReactNode, asks?: Readonly<{ title?: string }>) => React.ReactNode;
    /** What the Run was started with. */
    inputs: Readonly<Record<string, JsonValue>>;
    /** Starts this Run's Workflow again with other inputs and opens it. */
    onMeasure?: (inputs: Readonly<Record<string, JsonValue>>) => void;
    /** Starts another round with the same agreement, which knows what this one learned, and opens it. */
    onAnotherRound?: () => void;
    onRunAgain?: () => void;
    canAnswer: boolean;
    /** What the start of either says: on its way, waiting for an approval, or why it was refused. */
    startStatus?: React.ReactNode;
    initialOpenId?: string;
    onOpenSession: (sessionId: string) => void;
    /** Opens what a try changed; coming back shows that try again. */
    onOpenCommit: (sessionId: string, revision: string, tryId: string) => void;
    onOpenReviewHref: (href: ExperimentReviewHref, tryId: string) => void;
    onBack: () => void;
    /** Where the Run was started to work. */
    project?: Readonly<{ machineId: string; directory: string; workspaceRefId?: string }>;
    onOpenExperiments: (project: Readonly<{ workspaceRefId: string; directory: string }>) => void;
    onPause?: () => void;
    onResume?: () => void;
    onStop?: () => void;
    /** Asks the site of a stopped Run once more to bring its visitors back. */
    onTryAgain?: () => void;
    stop?: ExperimentVisitorStop;
    /** What the Run waits for before it can go on, in the words of its own page. */
    hold?: string;
    /** What it waits for the person to approve. */
    approval?: React.ReactNode;
    /** The question after a round is open beside the steps, with its answers. */
    questionInSteps?: boolean;
}>) {
    const { run, accountLifetime, title, definition, maxTries, spending, originalCommittedRevision, inputs, onMeasure, onAnotherRound, canAnswer, startStatus, project, onOpenSession, onOpenCommit, onOpenReviewHref, onOpenExperiments, steps, stepsUnderTitle, hold, stop, ...page } = props;
    const { view: drawn, experiment, failure } = useExperimentRunView({ run, accountLifetime, title, maxTries, spending, originalCommittedRevision, stop, definition });
    const goingBack = useExperimentGoBack({ runId: run.id, visitors: experiment?.visitors, ended: drawn !== null && drawn.end !== null, accountLifetime, canChange: canAnswer });
    const read = withServedVersion(drawn, goingBack.servesOriginal);
    const movedFrom = readExperimentRunMovedFrom(inputs);
    // Another computer has a note of its own that says why the kept version couldn't be measured there.
    const reasoned = read !== null && movedFrom === null && read.moved?.reason !== undefined ? { ...read, endReason: read.endReason ?? read.moved.reason } : read;
    const triesUntilMs = experiment?.triesBeganAtMs === undefined || typeof inputs.maxElapsedMs !== 'number' ? null : experiment.triesBeganAtMs + inputs.maxElapsedMs;
    const readTriesOver = React.useCallback((nowMs: number) => triesUntilMs !== null && triesUntilMs > nowMs ? triesUntilMs : null, [triesUntilMs]);
    const lastTry = useSessionListRuntimeDeadlineNowMs(readTriesOver, triesUntilMs !== null && run.state === 'running') >= (triesUntilMs ?? Infinity);
    const settled = reasoned === null ? null : { ...reasoned, ...(hold === undefined ? {} : { hold }), ...(lastTry ? { lastTry } : {}) };
    const nextOrder = settled === null || settled.visitors ? null : readExperimentNextOrder(settled);
    const updating = useExperimentUpdates({ runId: run.id, revision: run.revision, definition, experiment, goesOn: nextOrder !== null, accountLifetime });
    const goodEnough = updating && readExperimentGoodEnough(updating.updates);
    const view = settled === null || !goodEnough ? settled : withNextExperimentTarget(settled, Number(goodEnough.target));
    const question = useExperimentAnswer({ experiment, accountLifetime, canAnswer });
    const visitorQuestion = useExperimentVisitorAnswer({ experiment, accountLifetime, canAnswer });
    const workspaceRefs = useWorkspaceRefs();
    // An experiment that an Agent started names only the folder; that folder's Project holds the list it belongs to.
    const workspaceRefId = project && (project.workspaceRefId
        ?? resolveWorkflowProjectWorkspaceRefId({ ...project, serverId: accountLifetime.scope.serverId, workspaceRefs }));
    const tries = React.useMemo(() => view === null ? [] : [...view.tries, ...listExperimentOpenTries(view)], [view?.beside, view?.current, view?.tries]);
    const reviewProject = project && workspaceRefId ? { workspaceRefId, directory: project.directory } : undefined;
    const reviewByTry = useExperimentReviews({ scope: accountLifetime.scope, runId: run.id, tries, project: reviewProject });
    const sessionId = run.origin.originSessionId;
    const field = React.useRef<ExperimentMessageFieldHandle | null>(null);
    /** Begun in a try that covers the field on a phone: written as soon as the field is there again. */
    const begun = React.useRef<string | null>(null);
    const attachField = React.useCallback((handle: ExperimentMessageFieldHandle | null) => {
        field.current = handle;
        if (handle === null || begun.current === null) return;
        handle.begin(begun.current);
        begun.current = null;
    }, []);
    const agentName = describeExperimentAgent(useSessionSelector(sessionId ?? '', accountLifetime.scope.serverId, (session) => resolveAgentIdFromSessionMetadata(session?.metadata ?? null)));
    const [told, setTold] = React.useState<string | null>(null);
    const [again, setAgain] = React.useState<Readonly<{ id: string; message: string | null }> | null>(null);
    const mayChange = updating !== null && updating.editor !== 'not_the_starter';
    /** The words count from the next try on, and the Session keeps them as an ordinary message. */
    const say = async (id: string, text: string) => {
        const said = await updating!.change(id, (updates) => updates.said?.some((item) => item.id === id) ? null : { ...updates, said: [...updates.said ?? [], { id, text }] });
        return said.kind === 'refused' ? said.message : null;
    };
    const changeAgain = async (id: string, anew: boolean) => {
        const item = view?.tries.find((candidate) => candidate.id === id);
        if (!item || again?.message === null) return;
        setAgain({ id, message: null });
        const result = await updating!.change(randomUUID(), (updates) => {
            const rest = updates.dontTryAgain?.filter((entry) => entry.id !== id) ?? [];
            return (rest.length === (updates.dontTryAgain?.length ?? 0)) === anew ? null : { ...updates, dontTryAgain: anew ? rest : [...rest, { id, tryName: item.name }] };
        });
        setAgain(result.kind === 'refused' ? { id, message: result.message } : null);
    };
    /** Of several versions side by side it isn’t said one by one: the number counts from the next try. */
    const endsAsBegun = view?.beside ? null : view?.current?.order ?? null;
    const changeTarget = async (value: number) => {
        const result = await updating!.change(randomUUID(), (updates) => {
            const condition = readExperimentGoodEnough({ ...updating!.updates, ...updates });
            return condition && { ...updates, goodEnough: withExperimentTarget(condition, value) };
        });
        if (result.kind !== 'accepted') return result.kind === 'refused' ? result.message : t('experiments.changes.notTaken');
        const target = capitalizeExperimentWords(`${t(`experiments.comparators.${goodEnough!.comparator}`)} ${view!.measure.formatSpelled(value)}`);
        setTold([t('experiments.changes.targetFrom', { target, count: nextOrder! }), endsAsBegun === null ? null : t('experiments.changes.endsAsBegun', { count: endsAsBegun })].filter(Boolean).join(' '));
        return null;
    };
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
            seed: { prompt: message, ...(project ? { placement: { kind: 'exactTarget', serverId: accountLifetime.scope.serverId, machineId: project.machineId, directory: project.directory } } : {}) } }), { tag: 'ExperimentRunPage.repair' });
    };
    const problem = view?.before.problem;
    const begin = (message: 'messageDifferently' | 'messageDontTry') => (id: string) => {
        const item = view?.tries.find((candidate) => candidate.id === id);
        if (!item) return;
        const text = t(`experiments.${message}`, { name: item.name });
        if (field.current) field.current.begin(text);
        else begun.current = text;
    };
    /** Keep it: this version is measured once more, in a Run of its own that says whether it holds. */
    const keep = (id: string | null) => {
        const next = id === null || view === null || experiment === null ? null : writeExperimentKeepInputs(experiment, view, id, inputs, t('experiments.before'));
        if (next) onMeasure?.(next);
    };
    const keepAnyway = (id: string) => hand(view?.tries.find((candidate) => candidate.id === id)?.outcome === 'broke' ? 'keepAnyway' : 'keep', id);
    const fellId = view?.tries.find((item) => item.outcome === 'not_confirmed')?.id ?? null;

    // Until every try is read there is nothing true to draw. When that fails, the Run's own page says why.
    if (view === null) return failure === null ? <PageLoadingRows testID="experiment-loading" /> : <>{steps}</>;
    const bestId = view.bestId;
    const keptComparison = bestId === null ? undefined : reviewByTry.get(bestId)?.comparisonHref;
    const openKeptReview = view.visitors ? undefined : bestId !== null && keptComparison !== undefined ? () => onOpenReviewHref(keptComparison, bestId)
        : !reviewProject && sessionId !== undefined ? () => hand('review', bestId) : undefined;
    return (
        <ExperimentPage key={JSON.stringify([run.id, page.initialOpenId])} {...page} steps={(lead, asks) => <NavigationTitleChromeProvider showsTitle>{stepsUnderTitle(lead, asks)}</NavigationTitleChromeProvider>} view={view} tryEvidence={{ experiment, accountLifetime }} onOpenExperiments={project && workspaceRefId ? () => onOpenExperiments({ workspaceRefId, directory: project.directory }) : undefined}
            reviewByTry={reviewByTry} onOpenReviewHref={onOpenReviewHref} onReview={openKeptReview}
            onOpenSession={sessionId === undefined ? undefined : () => onOpenSession(sessionId)}
            note={view.moved && movedFrom !== null ? <ExperimentRunMovedNote view={view} runId={movedFrom} accountLifetime={accountLifetime} /> : undefined}
            question={question} more={onAnotherRound && !view.visitors && maxTries !== null && typeof inputs.maxElapsedMs === 'number' ? { tries: maxTries, time: describeExperimentTime(inputs.maxElapsedMs / 3_600_000), onStart: onAnotherRound } : undefined}
            visitorQuestion={visitorQuestion} goBack={goingBack.goBack} told={told} onToldClose={() => setTold(null)}
            notAgain={updating === null ? undefined : {
                agentName, has: (id) => updating.updates.dontTryAgain?.some((item) => item.id === id) === true,
                ...(mayChange ? { onChange: (id: string, anew: boolean) => { void changeAgain(id, anew); } } : {}),
                busyId: again?.message === null ? again.id : null, problem: again === null || again.message === null ? null : { id: again.id, message: again.message },
            }}
            target={updating?.editor === 'open' && goodEnough ? { comparator: goodEnough.comparator, value: goodEnough.target, running: endsAsBegun, onChange: changeTarget } : undefined}
            {...(onMeasure === undefined || view.visitors ? {} : { onKeep: () => keep(view.bestId), onKeepVersion: keep, onMeasureAgain: () => keep(fellId), onMeasureToday: () => onMeasure(inputs) })}
            {...(problem === undefined || measurement === null ? {} : { onRepair: () => repair(problem, measurement) })}
            {...(sessionId === undefined ? { messageField: startStatus } : {
                messageField: <>{startStatus}<ExperimentMessageField ref={attachField} runId={run.id} sessionId={sessionId} accountLifetime={accountLifetime} view={view}
                    sessionOnly={updating?.editor === 'not_the_starter'} onSay={mayChange ? say : undefined}
                    onSent={() => setTold(t(mayChange ? 'experiments.changes.reads' : 'experiments.changes.hasIt', { name: agentName }))} /></>,
                // With visitors, keeping is their site’s: the question of the round offers it.
                ...(view.visitors ? {} : { onKeepAnyway: keepAnyway }),
                onSeeChange: (id: string) => {
                    const revision = view.tries.find((item) => item.id === id)?.revision;
                    if (revision) onOpenCommit(sessionId, revision, id);
                },
                onTryDifferently: begin('messageDifferently'),
                onDontTryAgain: begin('messageDontTry'),
            })} />
    );
}
