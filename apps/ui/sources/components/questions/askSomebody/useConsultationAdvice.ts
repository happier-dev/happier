import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { readDiscussionMessagePartsV1 } from '@happier-dev/protocol/discussions/content';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useExecutionRunHeaders } from '@/hooks/session/useExecutionRunHeaders';
import { useEnsureSidechainsLoaded } from '@/hooks/session/useEnsureSidechainsLoaded';
import { createDiscussionClient } from '@/sync/api/discussions/discussionActions';
import { useActiveServerAccountScope, useSessionSelector, useSessionSidechainMessages } from '@/sync/domains/state/storage';
import { readPrivateSideQuestionAnswer, readSideQuestionAnswer } from '@/sync/domains/session/subagents/sideQuestions/sessionSideQuestionActions';
import { resolveSideQuestionStatus } from '@/sync/domains/session/subagents/sideQuestions/sideQuestionStatus';
import { getDiscussionRepository } from '@/sync/ops/discussions/discussionRepositoryRegistry';
import type { ExecutionRunHeaderReference } from '@/sync/runtime/executionRuns/executionRunHeaderReads';
import { resolveExecutionRunVisibleMessages } from '@/sync/domains/session/subagents/visibleMessages/resolveSessionSubagentVisibleMessages';

import type { Consultation, ConsultationAdvice, ConsultationFailure, ConsultationRoute, QuestionAdviceTarget } from './askSomebodyTypes';
import { readAskedAnswer } from './askedRequest';
import { consultationOccurrenceKey, readConsultationRecord, subscribeToConsultations } from './consultationState';
import { readAdviceForQuestion } from './readAdviceForQuestion';

type AdviceRow = ConsultationAdvice['advice'][number];
type DiscussionRoute = Extract<ConsultationRoute, { kind: 'discussion' }>;
const noAdvice: readonly AdviceRow[] = [];
const noMessages: readonly DiscussionOpenedMessageV1[] = [];
const noRefs: readonly ExecutionRunHeaderReference[] = [];
const noSidechains: readonly string[] = [];
const noopSubscribe = () => () => {};

const describeAskedAnswer = (content: DiscussionOpenedMessageV1['content']) => {
    const { index, cannotSay } = readAskedAnswer(content);
    return { ...(cannotSay ? { cannotSay: true as const } : {}), ...(index === null ? {} : { answersOne: true as const }) };
};

function adviceRows(messages: readonly DiscussionOpenedMessageV1[], route: DiscussionRoute,
    adviser: Consultation['adviser']): readonly AdviceRow[] {
    const root = messages.find(message => message.id === route.messageId);
    return messages.flatMap(message => {
        if (!message.content || message.id === route.messageId) return [];
        const addressedReply = message.replyTarget?.kind === 'message' && message.replyTarget.messageId === route.messageId;
        if (adviser.kind === 'person') {
            const directMessage = !message.replyTarget && root !== undefined && message.seq > root.seq;
            if (message.authorAccountId !== adviser.accountId || message.producerV1
                || (!addressedReply && !directMessage)) return [];
        } else if (!addressedReply || message.producerV1?.kind !== 'agent' || message.producerV1.sessionId !== route.adviserSessionId) {
            return [];
        }
        const text = readDiscussionMessagePartsV1(message.content).flatMap(part => part.t === 'text' ? [part.text] : []).join('').trim();
        return text ? [{ text, author: adviser.name, at: message.createdAt,
            ...(adviser.kind === 'person' ? describeAskedAnswer(message.content) : {}) }] : [];
    });
}

/** One Discussion, read and kept current while something shows it. */
export function useDiscussionThread(scope: ServerAccountScope | null | undefined, threadId: string | null | undefined) {
    const { binding } = useServerCredentialAccountScopeBinding(threadId ? scope?.serverId : undefined);
    const lifetime = binding?.isCurrent() && areServerAccountScopesEqual(binding.scope, scope) ? binding : null;
    const repository = useMemo(() => threadId && lifetime ? getDiscussionRepository({
        scope: lifetime.scope, address: { serverId: lifetime.scope.serverId }, accountLifetime: lifetime,
        client: createDiscussionClient({ scope: lifetime.scope, availability: 'available' }),
    }) : null, [threadId, lifetime]);
    useEffect(() => {
        if (!repository || !threadId) return;
        const abort = new AbortController();
        const unmount = repository.mount({ discussionId: threadId });
        void repository.refreshDiscussion(threadId, abort.signal).catch(() => {});
        return () => { abort.abort(); unmount(); };
    }, [repository, threadId]);
    const readThread = useCallback(() => threadId ? repository?.getSnapshot().threads[threadId] : undefined, [repository, threadId]);
    return useSyncExternalStore(repository?.subscribe ?? noopSubscribe, readThread, readThread);
}

export function useConsultationAdvice(consultation: Consultation | null, target?: QuestionAdviceTarget): ConsultationAdvice {
    const scope = consultation?.scope;
    const id = consultation?.id;
    const subscribe = useCallback((listener: () => void) => scope && id ? subscribeToConsultations(scope, listener) : () => {}, [scope, id]);
    const read = useCallback(() => scope && id ? readConsultationRecord(scope, id) : undefined, [scope, id]);
    const record = useSyncExternalStore(subscribe, read, read);
    const status = record?.state === 'asking' ? consultation?.state === 'asking' ? 'asking' : 'notConfirmed' : record?.state ?? 'sent';
    const route = status === 'sent' ? record?.route ?? null : null;
    const { binding } = useServerCredentialAccountScopeBinding(route?.serverId);
    const lifetime = binding?.isCurrent() && areServerAccountScopesEqual(binding.scope, scope) ? binding : null;

    const discussion = route?.kind === 'discussion' ? route : null;
    const thread = useDiscussionThread(scope, discussion?.discussionId);
    const messages = thread?.messages ?? noMessages;
    const discussionAdvice = useMemo(() => discussion && consultation ? adviceRows(messages, discussion, consultation.adviser) : noAdvice,
        [messages, discussion, consultation?.adviser]);

    const run = lifetime && route?.kind === 'run' ? route : null;
    const references = useMemo((): readonly ExecutionRunHeaderReference[] => run ? [{
        source: run.machineId ? { kind: 'execution_run', machineId: run.machineId, runId: run.runId }
            : { kind: 'execution_run', sessionId: run.sessionId, runId: run.runId },
        demanded: true, refreshKey: run.runId,
    }] : noRefs, [run]);
    const headers = useExecutionRunHeaders(run ? lifetime : null, references);
    const header = references[0] && headers.owner ? headers.owner.read(references[0].source) : null;
    const runStatus = resolveSideQuestionStatus({ unread: false }, header);
    const hosted = run && !run.machineId ? run : null;
    const activeScope = useActiveServerAccountScope(hosted?.serverId ?? null, Boolean(hosted));
    const hostedCurrent = Boolean(hosted && lifetime?.isCurrent() && areServerAccountScopesEqual(scope, activeScope));
    const sidechainIds = useMemo(() => hosted ? [hosted.sidechainId] : noSidechains, [hosted]);
    useEnsureSidechainsLoaded({ enabled: hostedCurrent, sessionId: hosted?.sessionId ?? '', sidechainIds });
    const ownerAccountId = useSessionSelector(hostedCurrent ? hosted?.sessionId ?? '' : '', hosted?.serverId, session => session?.ownerAccountId);
    const sidechain = useSessionSidechainMessages(hostedCurrent ? hosted?.sessionId ?? '' : '', hostedCurrent ? hosted?.sidechainId ?? null : null);
    const hostedAnswer = useMemo(() => hosted && runStatus.phase === 'answered' ? readSideQuestionAnswer(resolveExecutionRunVisibleMessages({
        runId: hosted.runId, ownerAccountId, messages: [], focusedMessages: sidechain,
    })) : '', [hosted, ownerAccountId, runStatus.phase, sidechain]);
    const [privateAnswer, setPrivateAnswer] = useState<{ route: typeof run; text?: string; failure?: ConsultationFailure } | null>(null);
    useEffect(() => {
        if (!run?.machineId || !lifetime || runStatus.phase !== 'answered') return;
        let current = true;
        void (async () => {
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            if (!current || !lifetime.isCurrent()) return;
            const result = await readPrivateSideQuestionAnswer({ scope: lifetime.scope, sessionId: run.sessionId }, run, createDefaultActionExecutor());
            if (current && lifetime.isCurrent()) setPrivateAnswer(result.ok ? { route: run, text: result.text } : { route: run, failure: result });
        })().catch(() => {
            if (current) setPrivateAnswer({ route: run, failure: { kind: 'failed', errorCode: 'outcome_unknown' } });
        });
        return () => { current = false; };
    }, [lifetime, run, runStatus.phase]);

    let advice = discussionAdvice;
    let visibleStatus: ConsultationAdvice['status'] = status;
    let failure = consultation?.failure;
    if (discussion) {
        if (advice.length) visibleStatus = 'advised';
        // It was sent. Only what keeps this person out of its thread is shown; a read that failed is made again.
        else if (thread?.errorCode && (thread.status === 'revoked' || thread.status === 'locked' || thread.signInTeamId)) {
            visibleStatus = 'failed';
            failure = { kind: 'failed', errorCode: thread.errorCode, signInTeamId: thread.signInTeamId };
        }
    }
    if (run && consultation) {
        const privateResult = privateAnswer?.route === run ? privateAnswer : null;
        const text = hostedAnswer || privateResult?.text;
        const cause = runStatus.failure ?? runStatus.readFailure;
        visibleStatus = runStatus.phase === 'offline' ? 'waitingForComputer'
            : runStatus.phase === 'answered' ? text ? 'advised' : privateResult?.failure ? 'failed' : 'sent'
            : runStatus.phase === 'running' ? 'working' : runStatus.phase;
        if (cause) failure = { ok: false, errorCode: cause.code, error: cause.message ?? cause.code, details: cause.runtimeIssueV1 };
        if (privateResult?.failure) failure = privateResult.failure;
        if (visibleStatus === 'advised' && text) {
            advice = [{ text, author: consultation.adviser.name, at: header?.run?.finishedAtMs ?? consultation.askedAt }];
        }
    }
    if (record && target) {
        const key = consultationOccurrenceKey(record.scope, target.occurrence);
        const first = record.positions[key];
        if (first !== undefined && record.occurrences.some(item => consultationOccurrenceKey(record.scope, item) === key)) {
            const position = first + target.questionIndex;
            advice = advice.map(row => {
                const suggestion = row.cannotSay ? null : readAdviceForQuestion(row.text, position, target.question, record.questionCount);
                return suggestion ? { ...row, suggestion } : row;
            });
        }
    }
    return { status: visibleStatus, ...(failure ? { failure } : {}), advice, open: record?.route ?? null };
}
