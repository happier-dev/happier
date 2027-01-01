import * as React from 'react';
import { ExecutionRunGetResponseAnswerSchema, type ExecutionRunGetResponse, type ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { ReviewArtifactV1, ReviewRunReferenceV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';

import { describeReviewFollowUpFailure, resolveReviewFollowUpAvailability, reviewFollowUpMachineUnavailable } from '@/components/sessions/reviews/findings/reviewFollowUpAvailability';
import { normalizeReviewFindingsMessagePayload } from '@/components/sessions/reviews/messages/reviewFindingsMessageDisplay';
import { resolveExecutionRunBackendLabel } from '@/components/sessions/runs/resolveExecutionRunBackendLabel';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { retainKeyedRows } from '@/sync/domains/state/structuralSharing';
import { socketApplyFrame } from '@/sync/engine/sessions/socketApplyFrame';
import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { isExecutionRunTargetUnavailable } from '@/sync/runtime/executionRuns/executionRunHeaderReads';
import { subscribeExecutionRunActivity } from '@/sync/runtime/executionRuns/executionRunActivityBus';
import { applyExecutionRunActivityState } from '@/sync/runtime/executionRuns/executionRunActivityState';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import type { ReviewFindingsMember } from '../finding/useReviewFindingsModel';
import { reviewRoundReviewerName, reviewRoundRunReviewerId } from '../reviewRoundReviewers';

export type ReviewQuestionRunReference = Extract<ReviewRunReferenceV1, { kind: 'execution' }>
    | Readonly<{ kind: 'execution'; runId: string; sessionId: string; machineId?: never }>;
type Reference = ReviewQuestionRunReference;
type ReviewRunMember = ReviewFindingsMember & Readonly<{ overviewMarkdown: string; reviewerContentKey: string }>;
export type ReviewQuestionRunsUnavailableReason = 'temporarily_unavailable' | 'run_missing' | 'read_failed';
export type ReviewQuestionRunsState =
    | Readonly<{ kind: 'loading' | 'no_questions' | 'ready' }>
    | Readonly<{ kind: 'unavailable'; reason: ReviewQuestionRunsUnavailableReason }>;

type QuestionOffer = NonNullable<ExecutionRunGetResponse['questionOffers']>[number];
export type ReviewRunQuestionOffer = Readonly<{
    key: string;
    runId: string;
    machineId: string;
    offer: QuestionOffer;
}>;

type Read = Readonly<{
    key: string;
    runId: string;
    member: ReviewRunMember | null;
    offers?: readonly ReviewRunQuestionOffer[];
    /** The reviewer run's public state (who ran it, on which model, how it ended), last known on a failed read. */
    run: ExecutionRunPublicState | null;
    /** How many findings its retained result holds; `null` when it published none. */
    findingsCount: number | null;
    unavailableReason: ReviewQuestionRunsUnavailableReason | null;
}>;

/** One reviewer run of the round as its Machine last answered. */
export type ReviewRoundRunRead = Pick<Read, 'run' | 'findingsCount' | 'unavailableReason'>;

function readUnavailableReason(error: unknown): ReviewQuestionRunsUnavailableReason {
    const code = error instanceof WorkflowActionError ? error.rawCode : null;
    if (isExecutionRunTargetUnavailable(code)) return 'temporarily_unavailable';
    if (code === 'execution_run_not_found') return 'run_missing';
    return 'read_failed';
}
const EMPTY_RUNS: readonly ReviewRunReferenceV1[] = Object.freeze([]);
const EMPTY_READS: readonly Read[] = Object.freeze([]);
const EMPTY_MEMBERS: readonly ReviewRunMember[] = Object.freeze([]);
const EMPTY_RUN_READS: ReadonlyMap<string, Read> = new Map();
const EMPTY_COMMENTS: ReviewFindingsMember['commentByFindingId'] = new Map();
const referenceKey = (reference: Reference) => JSON.stringify([reference.machineId, reference.sessionId ?? null, reference.runId]);

/**
 * The selected round's reviewer runs, read at their original Home and Machine while a tab that shows them is open
 * (Findings for questions, Runs and Activity for who ran and how it ended): one read per run serves all three.
 */
export function useReviewQuestionRuns(params: Readonly<{
    runs: readonly (ReviewRunReferenceV1 | ReviewQuestionRunReference)[] | undefined;
    round?: ReviewArtifactV1['rounds'][number];
    /** The whole Review's roster (`reviewRosterOf`), so a reviewer keeps the name its round card gives it. */
    roster?: Parameters<typeof reviewRoundReviewerName>[2];
    accountLifetime: ServerAccountScopeLifetime | null;
    enabled: boolean;
    canFollowUp?: boolean;
    includeStructured?: boolean;
}>) {
    const round = params.round;
    const roster = params.roster;
    const includeStructured = params.includeStructured ?? true;
    const running = round?.state === 'running';
    const summaries = round?.state !== 'running' ? round?.reviewerQuestionSummaries : undefined;
    const storedMembers = React.useMemo((): readonly ReviewRunMember[] => {
        if (!params.enabled || summaries === undefined) return EMPTY_MEMBERS;
        return summaries.map(summary => {
            const { runId, callId, backendId } = summary.runRef;
            const reference = round?.runs.find(run => run.runId === runId);
            const reviewerContentKey = reference?.kind === 'workflow' ? JSON.stringify([runId, callId]) : runId;
            const sessionId = reference?.kind === 'execution' ? reference.sessionId ?? null : null;
            const machineId = reference?.kind === 'execution' ? reference.machineId : null;
            return { runId, backendId, reviewerContentKey,
                reviewerLabel: round ? reviewRoundReviewerName(round, summary.reviewerId, roster) : summary.runRef.backendId,
                sessionId, machineId, followUp: resolveReviewFollowUpAvailability(summary.runRef, { machineId }),
                overviewMarkdown: summary.overviewMarkdown ?? '', questions: summary.questions, assumptions: summary.assumptions,
                findings: [], commentByFindingId: EMPTY_COMMENTS, originalByFindingId: {}, threadsByFindingId: {}, threadRefsByFindingId: {} };
        });
    }, [params.enabled, summaries, round, roster]);
    const runs = params.runs ?? EMPTY_RUNS;
    const storedQuestions = summaries !== undefined && includeStructured;
    const canFollowUp = params.canFollowUp !== false;
    const references = React.useMemo(() => {
        const execution = runs.filter((run): run is Reference => run.kind === 'execution');
        if (!storedQuestions) return execution;
        if (!canFollowUp) return [];
        const actionable = new Set(storedMembers.filter(member => member.followUp.available
            && member.questions.some(question => question.status === 'open')).map(member => member.runId));
        return execution.filter(reference => actionable.has(reference.runId));
    }, [runs, storedQuestions, storedMembers, canFollowUp]);
    const readEnabled = params.enabled;
    const lifetime = params.accountLifetime;
    const key = React.useMemo(() => JSON.stringify([lifetime?.scope, references]), [lifetime, references]);
    const [snapshot, setSnapshot] = React.useState<Readonly<{
        key: string; reads: readonly Read[]; loading: boolean; includeStructured: boolean; retryVersion: number;
    }>>({ key: '', reads: EMPTY_READS, loading: false, includeStructured: false, retryVersion: 0 });
    const snapshotRef = React.useRef(snapshot);
    snapshotRef.current = snapshot;
    const [retryVersion, retry] = React.useReducer(value => value + 1, 0);
    React.useEffect(() => {
        if (!readEnabled || !lifetime || references.length === 0) return;
        const retained = snapshotRef.current;
        const reuseSettledRead = !running && retained.key === key && retained.retryVersion === retryVersion
            && (!includeStructured || retained.includeStructured) && retained.reads.length > 0;
        const controller = new AbortController();
        const pending = new Set<Reference>();
        let loading = false;
        let cancelScheduledRead: (() => void) | null = null;
        const schedule = () => {
            if (loading || cancelScheduledRead || pending.size === 0 || controller.signal.aborted) return;
            cancelScheduledRead = socketApplyFrame.schedule(() => {
                cancelScheduledRead = null;
                void load([]);
            }, 0);
        };
        const load = async (requested: readonly Reference[] = references) => {
            for (const reference of requested) pending.add(reference);
            if (loading) return;
            loading = true;
            setSnapshot(previous => previous.key === key && previous.reads.length > 0 ? previous
                : ({ key, reads: previous.key === key ? previous.reads : EMPTY_READS, loading: true, includeStructured, retryVersion }));
            if (pending.size > 0 && !controller.signal.aborted) {
                const requested = [...pending]; pending.clear();
                const next = await Promise.all(requested.map(async (reference): Promise<Read> => {
                    try {
                        const { machineId } = reference;
                        const response = await callWorkflowAction({ actionId: 'execution.run.get',
                            input: { sessionId: reference.sessionId ?? null, runId: reference.runId, includeStructured, includeLatestToolResult: false },
                            context: reference.machineId ? { executionRunTargetMachineId: reference.machineId } : {}, accountLifetime: lifetime,
                            signal: controller.signal, parseResult: value => ExecutionRunGetResponseAnswerSchema.parse(value) });
                        const payload = response.reviewFindings;
                        const normalized = payload ? normalizeReviewFindingsMessagePayload(payload) : null;
                        const member: ReviewRunMember | null = normalized ? {
                            runId: reference.runId, backendId: normalized.runRef.backendId, reviewerContentKey: reference.runId,
                            reviewerLabel: resolveExecutionRunBackendLabel(response.run.backendTarget) ?? normalized.runRef.backendId,
                            sessionId: reference.sessionId ?? null, machineId: reference.machineId ?? null,
                            followUp: resolveReviewFollowUpAvailability(normalized.runRef, {
                                machineId: reference.machineId ?? null, lifecycle: response.run.lifecycle,
                            }),
                            overviewMarkdown: normalized.overviewMarkdown,
                            questions: normalized.questions, assumptions: normalized.assumptions,
                            findings: normalized.findings, commentByFindingId: EMPTY_COMMENTS, originalByFindingId: {}, threadsByFindingId: {}, threadRefsByFindingId: {},
                        } : null;
                        return { key: referenceKey(reference), runId: reference.runId, member, run: response.run,
                            findingsCount: normalized ? normalized.findings.length : null, unavailableReason: null,
                            offers: machineId === undefined ? undefined : response.questionOffers?.map(offer => ({
                                key: JSON.stringify([referenceKey(reference), offer.requestId]),
                                runId: reference.runId, machineId, offer,
                            })),
                        };
                    } catch (error) {
                        return { key: referenceKey(reference), runId: reference.runId, member: null, run: null, findingsCount: null,
                            unavailableReason: readUnavailableReason(error) };
                    }
                }));
                if (controller.signal.aborted || !lifetime.isCurrent()) return;
                setSnapshot(previous => {
                    const prior = previous.key === key ? previous.reads : EMPTY_READS;
                    const previousByKey = new Map(prior.map(read => [read.key, read]));
                    const updates = new Map(next.map(read => [read.key, read]));
                    const incoming = references.flatMap(reference => {
                        const id = referenceKey(reference);
                        const before = previousByKey.get(id);
                        const update = updates.get(id);
                        return update ? [update.unavailableReason ? { ...update, member: before?.member ?? null, run: before?.run ?? null,
                            findingsCount: before?.findingsCount ?? null } : !includeStructured ? { ...update,
                            member: update.member ?? before?.member ?? null,
                            findingsCount: update.findingsCount ?? before?.findingsCount ?? null } : update] : before ? [before] : [];
                    });
                    const reads = retainKeyedRows(prior, incoming, read => read.key);
                    const structuredCoverage = includeStructured || (previous.key === key && previous.includeStructured);
                    if (previous.key === key && reads === prior && !previous.loading
                        && previous.includeStructured === structuredCoverage && previous.retryVersion === retryVersion) return previous;
                    return { key, reads, loading: pending.size > 0, includeStructured: structuredCoverage, retryVersion };
                });
            }
            loading = false;
            schedule();
        };
        if (!reuseSettledRead) void load();
        const activity = references.map(reference => subscribeExecutionRunActivity(reference.sessionId !== undefined
            ? { serverId: lifetime.scope.serverId, sessionId: reference.sessionId }
            : { serverId: lifetime.scope.serverId, machineId: reference.machineId ?? '' }, event => {
            if (event.runId === reference.runId || (running && event.runId === null)) {
                const retained = snapshotRef.current;
                const prior = retained.key === key ? retained.reads.find(read => read.key === referenceKey(reference)) : null;
                // Findings can change while a retained Run stays running. Only
                // lean readers can be satisfied by the public-state projection.
                const next = !includeStructured && !loading && prior && !prior.unavailableReason
                    ? applyExecutionRunActivityState(prior, event) : null;
                if (next) {
                    setSnapshot(previous => previous.key === key ? { ...previous,
                        reads: previous.reads.map(read => read.key === next.key ? next : read) } : previous);
                    return;
                }
                pending.add(reference);
                schedule();
            }
        }));
        const reconnect = subscribeHomeAccountChange(event => {
            if (event.source === 'connected' && areServerProfileIdentifiersEquivalent(event.serverId, lifetime.scope.serverId)) void load();
        }, { reconnect: 'refresh' });
        return () => { controller.abort(); cancelScheduledRead?.(); pending.clear(); activity.forEach(dispose => dispose()); reconnect(); };
    }, [readEnabled, running, includeStructured, lifetime, references, key, retryVersion]);
    const reads = readEnabled && snapshot.key === key ? snapshot.reads : EMPTY_READS;
    // One reviewer name wherever it is shown: the round card's (`reviewRoundReviewers`), never the engine's id.
    const members = React.useMemo(() => reads.length > 0 ? reads.flatMap(read => {
        if (!read.member) return [];
        const reviewerId = round ? reviewRoundRunReviewerId(round, read.runId) : null;
        return [round && reviewerId ? { ...read.member, reviewerLabel: reviewRoundReviewerName(round, reviewerId, roster) } : read.member];
    }) : EMPTY_MEMBERS, [reads, round, roster]);
    const runReads = React.useMemo(() => reads.length > 0 ? new Map(reads.map(read => [read.runId, read])) : EMPTY_RUN_READS, [reads]);
    const settledMembers = React.useMemo(() => {
        if (!storedQuestions || references.length === 0) return storedMembers;
        const demanded = new Set(references.map(reference => reference.runId));
        return storedMembers.map(member => {
            if (!demanded.has(member.runId)) return member;
            const read = runReads.get(member.runId);
            return { ...member, questions: read?.member?.questions ?? member.questions,
                followUp: read?.unavailableReason === 'temporarily_unavailable'
                    ? reviewFollowUpMachineUnavailable()
                    : !read?.unavailableReason && read?.member ? read.member.followUp
                        : { available: false as const, reason: describeReviewFollowUpFailure('review_follow_up_resume_unavailable') } };
        });
    }, [references, runReads, storedMembers, storedQuestions]);
    const visibleMembers = summaries === undefined ? members : settledMembers;
    const offers = React.useMemo(() => reads.flatMap(read => read.offers ?? []), [reads]);
    const unavailableReason = reads.find(read => read.unavailableReason === 'temporarily_unavailable')?.unavailableReason
        ?? reads.find(read => read.unavailableReason !== null)?.unavailableReason;
    let state: ReviewQuestionRunsState;
    if (unavailableReason) state = { kind: 'unavailable', reason: unavailableReason };
    else if (readEnabled && references.length > 0 && (snapshot.key !== key || snapshot.loading)) state = { kind: 'loading' };
    else state = { kind: offers.length > 0 || visibleMembers.some(member => member.questions.length > 0) ? 'ready' : 'no_questions' };
    return { members: visibleMembers, offers, runs: runReads, state, retry };
}
