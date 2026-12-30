import * as React from 'react';

import { ComposerAuxiliaryFrame } from '@/components/sessions/shell/view/ComposerAuxiliaryFrame';
import { QuestionSendGroup } from '@/components/tools/renderers/workflow/QuestionSendGroup';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';

import { useHandOverOpen } from '@/components/sessions/stayInCharge/handOverPageState';

import type { SessionWorkSources } from './sessionWorkSources';
import { useSessionWorkOpeners } from './useSessionWorkOpeners';
import { useWorkReportContentDemand } from './useWorkReportContentDemand';
import { readWorkerQuestionTarget, useWorkerQuestionChoice, type WorkerQuestionTarget } from './workerQuestionChoice';
import { WorkNeedsYouCard } from './WorkNeedsYouCard';
import type { WorkItem } from './workProjection';

type WaitingWorker = Readonly<{ item: WorkItem; target: WorkerQuestionTarget }>;

/**
 * A helper's question above its lead's message field (Agents at work, story 2 `question`): one at a time, the one the
 * person pressed in Work or the first that waits. It reads nothing while no helper waits.
 */
export const SessionWorkerQuestion = React.memo(function SessionWorkerQuestion(props: Readonly<{
    scopeId: string | null; sources: SessionWorkSources; needsYou: readonly WorkItem[];
    /** The message field below asks something itself, which comes first; a Run's question is already part of it. */
    leadAsks?: boolean;
}>) {
    const { sessionId, serverId } = props.sources;
    const { itemKey } = useWorkerQuestionChoice(sessionId);
    const waiting = React.useMemo(() => {
        const lead = normalizeSessionAddress(serverId, sessionId);
        return props.needsYou.flatMap(item => {
            const target = readWorkerQuestionTarget(item, lead);
            return target && !(props.leadAsks && target.runId) ? [{ item, target }] : [];
        });
    }, [props.leadAsks, props.needsYou, serverId, sessionId]);
    const shown = props.leadAsks ? waiting.some(({ item }) => item.key === itemKey) : waiting.length > 0;
    return shown ? <WaitingQuestion scopeId={props.scopeId} sources={props.sources} waiting={waiting} /> : null;
});

function WaitingQuestion(props: Readonly<{ scopeId: string | null; sources: SessionWorkSources; waiting: readonly WaitingWorker[] }>) {
    const { sources, waiting } = props;
    const choice = useWorkerQuestionChoice(sources.sessionId);
    const index = Math.max(0, waiting.findIndex(({ item }) => item.key === choice.itemKey));
    const { item, target } = waiting[index]!;
    // While the lead changes hands the question keeps its place in one line, so the page keeps the room.
    const handingOver = useHandOverOpen({ sessionId: sources.sessionId, serverId: sources.serverId ?? '' });
    const demanded = React.useMemo(() => [item], [item]);
    useWorkReportContentDemand(demanded, sources.serverId, true, true);
    const { openItem } = useSessionWorkOpeners({
        sessionId: sources.sessionId, serverId: sources.serverId, scopeId: props.scopeId ?? '',
        subagents: sources.agentActivity.subagents, agentActivity: sources.agentActivity,
    });
    const nextKey = waiting[(index + 1) % waiting.length]!.item.key;
    const { show } = choice;
    return (
        <ComposerAuxiliaryFrame>
            {/* What one helper asks goes out with one Send, however many questions it is. */}
            <QuestionSendGroup key={item.key}>
                <WorkNeedsYouCard
                    item={item}
                    {...target}
                    startsFolded={handingOver}
                    onOpen={openItem}
                    pager={waiting.length > 1 ? { position: index + 1, total: waiting.length, onNext: () => show(nextKey) } : undefined}
                />
            </QuestionSendGroup>
        </ComposerAuxiliaryFrame>
    );
}
