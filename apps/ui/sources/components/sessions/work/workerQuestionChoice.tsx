import * as React from 'react';

import type { SessionAddress } from '@/sync/domains/session/sessionAddress';

import type { WorkItem } from './workProjection';

/** Where a waiting helper's request is held: its own Session, or this Session under the Run that raised it. */
export type WorkerQuestionTarget = SessionAddress & Readonly<{ runId?: string }>;

/** A question or permission the person can answer above the message field; blocked work has nothing to answer there. */
export function readWorkerQuestionTarget(item: WorkItem, lead: SessionAddress | null): WorkerQuestionTarget | null {
    if (!lead || item.status.bucket !== 'needs_you') return null;
    if (item.status.attentionType !== 'decision' && item.status.attentionType !== 'approval') return null;
    if (item.open.kind === 'session') return { serverId: lead.serverId, sessionId: item.open.sessionId };
    if (item.kind === 'background_run' && item.open.kind === 'agent_activity' && item.open.runId) {
        return { ...lead, runId: item.open.runId };
    }
    return null;
}

type WorkerQuestionChoice = Readonly<{
    /** The helper whose question the person asked to see; null follows the order of Work. */
    itemKey: string | null;
    show: (itemKey: string) => void;
}>;

const NO_CHOICE: WorkerQuestionChoice = { itemKey: null, show: () => {} };
const WorkerQuestionChoiceContext = React.createContext<WorkerQuestionChoice>(NO_CHOICE);

/** Work's rows choose which helper's question the message field shows. Mounted once per Session, beside its Work sources. */
export function WorkerQuestionChoiceProvider(props: React.PropsWithChildren) {
    const [itemKey, show] = React.useState<string | null>(null);
    return (
        <WorkerQuestionChoiceContext.Provider value={React.useMemo(() => ({ itemKey, show }), [itemKey])}>
            {props.children}
        </WorkerQuestionChoiceContext.Provider>
    );
}

export function useWorkerQuestionChoice(): WorkerQuestionChoice {
    return React.useContext(WorkerQuestionChoiceContext);
}
