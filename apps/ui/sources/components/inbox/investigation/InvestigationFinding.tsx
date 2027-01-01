import * as React from 'react';
import { View } from 'react-native';
import type { Href } from 'expo-router';
import { StyleSheet } from 'react-native-unistyles';
import type { Message } from '@happier-dev/session-core/messages';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { describeDiscussionAudience, readDiscussionUnableReaders } from '@/components/discussions/discussionAudience';
import { QuestionKeptPicture } from '@/components/tools/renderers/workflow/QuestionAnswerMedia';
import { KeptAnswerWait } from '@/components/tools/shell/permissions/KeptAnswerWait';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { useTranscriptMarkdownTextStyle } from '@/components/sessions/transcript/transcriptMarkdownTypography';
import { useSessionCollaborationAvailability } from '@/hooks/session/useSessionCollaborationAvailability';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useSessionMessages } from '@/sync/store/hooks';
import { t } from '@/text';
import { findLast } from '@/utils/findLast';

import { readFinding, readInvestigationSources, takesReply, type InvestigationRow } from './investigation';
import { InvestigationReplies } from './InvestigationReplies';
import { openInvestigation, readInvestigationFirstUserMessage } from './investigationSession';
import { readInvestigationText, readWordsAboveFinding } from './investigationText';

type FirstMessage = Extract<Message, { kind: 'user-text' }>;
type FindingMessage = Extract<Message, { kind: 'agent-text' }>;
const noRows: readonly InvestigationRow[] = [];
const nothing = { cause: undefined, rows: noRows };
const noSubscription = () => () => {};
const readNothing = () => nothing;

/** The finding as the conversation shows it: what is common, then a reply for each that can be changed, taken out and sent. */
export function InvestigationFinding(props: Readonly<{ message: FindingMessage; sessionId: string; serverId: string | null; canSend: boolean }>) {
    const { message, sessionId, serverId } = props;
    const router = useRouter();
    const textStyle = useTranscriptMarkdownTextStyle();
    const { messages } = useSessionMessages(sessionId);
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const availability = useSessionCollaborationAvailability(serverId ?? '');
    const loaded = React.useMemo(() => messages.find((item): item is FirstMessage => item.kind === 'user-text' && readInvestigationSources(item.text) !== null), [messages]);
    // A long conversation opens at its end; what was asked is then read from the Home.
    const [beginning, setBeginning] = React.useState<FirstMessage | null>(null);
    const missing = loaded === undefined;
    React.useEffect(() => {
        if (!missing || !binding) return;
        const abort = new AbortController();
        void readInvestigationFirstUserMessage({ lifetime: binding, sessionId, signal: abort.signal }).then(found => { if (!abort.signal.aborted) setBeginning(found); }, () => {});
        return () => abort.abort();
    }, [binding, missing, sessionId]);
    const first = loaded ?? beginning;
    const review = React.useMemo(() => first && binding?.isCurrent()
        ? openInvestigation({ lifetime: binding, sessionId, firstUserMessage: first, availability }) : null, [availability, binding, first, sessionId]);
    React.useEffect(() => { review?.updateTranscript(messages); }, [messages, review]);
    const state = React.useSyncExternalStore(review?.subscribe ?? noSubscription, review?.read ?? readNothing, review?.read ?? readNothing);
    // Somebody who only reads this Session sees the same replies, with nothing to press.
    const stated = React.useMemo(() => (review || !first ? [] : readInvestigationSources(first.text) ?? []).map((source, index): InvestigationRow =>
        ({ position: index + 1, source, proposal: null, draft: null, edited: false, status: 'noDraft' })), [first, review]);
    const known = review ? state.rows : stated;
    const count = known.length;
    // Replies are sent from the newest finding alone; an earlier one stays readable as what was said then.
    const newest = React.useMemo(() => findLast(messages, item => item.kind === 'agent-text' && readFinding(item.text, Math.max(count, 1)) !== null)?.id, [count, messages]);
    const live = props.canSend && review !== null && newest === message.id;
    const finding = React.useMemo(() => readFinding(message.text, Math.max(count, 1)), [count, message.text]);
    const words = readWordsAboveFinding(message.text);
    const viewer = binding?.scope.accountId ?? '';

    const [audiences, setAudiences] = React.useState<ReadonlyMap<number, string>>(new Map());
    const posts = live ? state.rows.filter(row => row.source.kind === 'discussion' && (row.status === 'ready' || row.status === 'refused')).map(row => row.position).join() : '';
    React.useEffect(() => {
        if (!posts || !review) return;
        const abort = new AbortController();
        for (const position of posts.split(',').map(Number)) void review.reviewDiscussion(position, abort.signal).then(outcome => {
            if (abort.signal.aborted || outcome?.kind !== 'succeeded') return;
            const preview = outcome.value.audiencePreview;
            const cannotOpen = readDiscussionUnableReaders(outcome.value);
            if (preview?.reviewedAudience) setAudiences(current => new Map(current).set(position, describeDiscussionAudience(preview, viewer, cannotOpen)));
        }, () => {});
        return () => abort.abort();
    }, [posts, review, viewer]);

    // While its lines still arrive, or when they can't be read, the words above them stand alone.
    if (!finding) return words ? <MarkdownView markdown={words} profile="transcript" selectable textStyle={textStyle} /> : null;
    const markdown = count === 0 ? readInvestigationText(message.text) ?? words : words || (finding.cause ?? t('investigation.nothingInCommon', { count }));
    const rows = live ? state.rows : known.map((row): InvestigationRow => ({ ...row, draft: finding.proposals.get(row.position) ?? null, status: 'noDraft' }));
    return (
        <View testID="investigation.finding" style={styles.finding}>
            <MarkdownView markdown={markdown} profile="transcript" selectable textStyle={textStyle} />
            {/* One thing that takes no reply is said in the words alone. */}
            {rows.length > 1 || rows.some(takesReply) ? (
                <InvestigationReplies rows={rows} audiences={audiences} onSendAll={(positions) => { void review?.send([...positions]); }}
                    actions={{
                        open: route => router.push(route as Href),
                        picture: source => source.picture && serverId ? <QuestionKeptPicture role="mark" serverId={serverId} picture={source.picture} testID={`investigation.picture:${source.id}`} /> : null,
                        waiting: source => source.kind === 'question' && serverId ? <KeptAnswerWait address={{ serverId, sessionId: source.sessionId }} /> : null,
                        ...(live && review ? {
                            edit: review.edit, takeOut: review.takeOut, putBack: review.putBack,
                            send: (position: number) => { void review.send([position]); },
                            retry: (position: number) => { void review.retry(position); },
                            checkAgain: (position: number) => { void review.checkAgain(position); },
                        } : {}),
                    }} />
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({ finding: { gap: theme.space.s12 } }));
