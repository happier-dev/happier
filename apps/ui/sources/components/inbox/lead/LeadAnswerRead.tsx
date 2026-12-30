import * as React from 'react';

import type { DecisionHistoryRow, DecisionHistorySource } from '@/activity/history/decisionHistoryTypes';
import type { LeadAnswers } from '@/activity/leadAnswers/leadAnswerTypes';
import { useLeadAnswers } from '@/activity/leadAnswers/useLeadAnswers';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { LEAD_ANSWER_WINDOW_CHROME, LeadAnswerWindow } from './LeadAnswerWindow';

type Scope = DecisionHistorySource['scope'];
type Props = Readonly<{
    scope: Scope;
    /** What was decided before, in every Home; the window tries the rule on this Account's own questions. */
    decisions: readonly DecisionHistoryRow[];
    questionsLoading: boolean;
    children: (read: Readonly<{
        /** Null until the first read arrives. */
        lead: LeadAnswers | null;
        reading: boolean;
        open?: () => void;
        readAgain: () => void;
    }>) => React.ReactNode;
}>;

/** One Account's saved rule, read again after its window closes. Until that read arrives, the last one stands. */
export function LeadAnswerRead(props: Props) {
    return <AccountRead key={JSON.stringify([props.scope.serverId, props.scope.accountId])} {...props} />;
}

function AccountRead({ scope, decisions, questionsLoading, children }: Props) {
    const { lead, reading, readAgain, reader } = useSavedLeadAnswers(scope);
    const displayed = React.useRef<{ id: string; known: LeadAnswers } | null>(null);
    const questions = React.useMemo(() => decisions.filter(row => row.kind === 'question' && !row.workflowReview
        && row.source.scope.serverId === scope.serverId && row.source.scope.accountId === scope.accountId),
        [decisions, scope.accountId, scope.serverId]);
    const onClosed = React.useCallback(() => {
        displayed.current = null;
        readAgain();
    }, [readAgain]);
    React.useEffect(() => {
        if (!displayed.current) return;
        const { id, known } = displayed.current;
        Modal.update<WindowProps & CustomModalInjectedProps>(id, { scope, known, questions, questionsLoading, onClosed });
    }, [onClosed, questions, questionsLoading, scope]);
    const open = lead ? () => {
        const id = Modal.show({ component: SavedLeadAnswerWindow, chrome: LEAD_ANSWER_WINDOW_CHROME,
            props: { scope, known: lead, questions, questionsLoading, onClosed } });
        displayed.current = { id, known: lead };
    } : undefined;
    return <>{reader}{children({ lead, reading, open, readAgain })}</>;
}

type SavedRead = Readonly<{ turn: number; lead: LeadAnswers }>;

/** Reads the saved rule, and again on request; what stands around `reader` is never remounted by it. */
function useSavedLeadAnswers(scope: Scope) {
    const [turn, setTurn] = React.useState(0);
    const [read, setRead] = React.useState<SavedRead | null>(null);
    const readAgain = React.useCallback(() => setTurn(current => current + 1), []);
    return {
        lead: read?.lead ?? null, reading: read?.turn !== turn, readAgain,
        reader: <MountedRead key={turn} turn={turn} scope={scope} onRead={setRead} />,
    };
}

/** Mounting is the read. */
const MountedRead = React.memo(function MountedRead(props: Readonly<{ turn: number; scope: Scope; onRead: (read: SavedRead) => void }>) {
    const lead = useLeadAnswers(props.scope);
    React.useEffect(() => { if (lead.status !== 'loading') props.onRead({ turn: props.turn, lead }); });
    return null;
});

type WindowProps = Readonly<{
    scope: Scope;
    known: LeadAnswers;
    questions: readonly DecisionHistoryRow[];
    questionsLoading: boolean;
    onClosed: () => void;
}>;

/** The window over the owner's fresh read. What the page already knew fills it until that read arrives. */
function SavedLeadAnswerWindow({ scope, known, onClosed, ...window }: WindowProps & CustomModalInjectedProps) {
    const { lead: freshlyRead, reading, readAgain, reader } = useSavedLeadAnswers(scope);
    const lead = freshlyRead ?? known;
    React.useEffect(() => onClosed, [onClosed]);
    return <>{reader}<LeadAnswerWindow {...window} lead={reading ? { ...lead, status: 'loading' } : lead} onReadAgain={readAgain} /></>;
}
