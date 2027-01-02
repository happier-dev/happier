import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { CommentWalkComment, CommentWalkProps } from '@happier-dev/plugin-ui/components';
import type { ReviewFinding } from '@happier-dev/protocol/reviews/ReviewFinding';

import { ReviewFindingCodeLines } from '@/components/reviews/finding/ReviewFindingBody';
import { ReviewOneByOne, type ReviewWalkRow } from '@/components/reviews/oneByOne/ReviewOneByOne';
import { ReviewWalkCardLink } from '@/components/reviews/oneByOne/ReviewWalkCardLink';
import { ReviewWalkNarrowContext } from '@/components/reviews/oneByOne/ReviewWalkFrame';
import { AgentInput } from '@/components/sessions/agentInput';
import type { AgentInputSendOptions } from '@/components/sessions/agentInput/agentInputSendOptions';
import { GitPullRequestProviderMark } from '@/components/sessions/panes/git/pullRequest/GitPullRequestProviderMark';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { reviewFindingDecisionLabel } from '@/components/sessions/reviews/findings/ReviewFindingRow';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { NavigationTitleChromeProvider } from '@/components/ui/layout/navigationTitleChrome';
import { useWindowSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { CustomModal } from '@/modal/components/CustomModal';
import { PageModalPortal } from '@/modal/portal/PageModalPortal';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { stripMarkdown } from '@/utils/sessions/messageUtils';

import { splitCommentBody } from './splitCommentBody';

type Decision = 'accept' | 'reject';
type Answers = Readonly<{
    decisions: Readonly<Record<string, Decision>>;
    /** What this person wrote over there from here. */
    replies: Readonly<Record<string, string>>;
    /** Handed over in a message, so they aren't asked about again. */
    sent: ReadonlySet<string>;
    /** An answer that may have arrived, and why it isn't offered again. */
    held: Readonly<Record<string, string>>;
}>;
/** The choices a page keeps while it is open, under the object it made for them. Never stored. */
const kept = new WeakMap<object, Answers>();
const NO_ANSWERS: Answers = { decisions: {}, replies: {}, sent: new Set(), held: {} };
const NO_REVIEWERS: ReviewWalkRow['reviewers'] = [];

const without = <Value,>(record: Readonly<Record<string, Value>>, key: string) => Object.fromEntries(Object.entries(record).filter(([id]) => id !== key));

/** A comment in the shape the walk goes through. Nothing here is a stored finding. */
function commentFinding(comment: CommentWalkComment): ReviewFinding {
    const { title } = splitCommentBody(comment.body);
    return { id: comment.id, title: title ?? (stripMarkdown(comment.body).trim().slice(0, 160) || comment.author), severity: 'high', category: 'correctness', summary: comment.body || comment.author,
        ...(comment.path ? { filePath: comment.path } : {}), ...(comment.line ? { startLine: comment.line } : {}) };
}

/**
 * The comments people and bots wrote elsewhere, gone through in the Review's own walk. This says how many are open and
 * opens it. Their state stays with the place they are in: the choices here last while its page is open, a reply is
 * written there at once, and what is to be fixed goes out in the one message at the end.
 */
export function CommentWalk(props: CommentWalkProps): React.ReactElement | null {
    const { theme } = useUnistyles();
    const { keep } = props;
    const [answers, setAnswers] = React.useState<Answers>(() => (keep && kept.get(keep)) ?? NO_ANSWERS);
    React.useEffect(() => { if (keep) kept.set(keep, answers); }, [answers, keep]);
    // The walk keeps the comments it was opened with; one that comes or goes meanwhile counts when it opens again.
    const [walk, setWalk] = React.useState<readonly CommentWalkComment[] | null>(null);
    const close = React.useCallback(() => setWalk(null), []);
    const { comments, sourceName: source } = props;
    if (comments.length === 0 && walk === null) return null;
    const open = comments.filter(({ id }) => !answers.sent.has(id) && answers.replies[id] === undefined && answers.decisions[id] === undefined).length;
    const chosen = comments.some(({ id }) => answers.decisions[id] === 'accept');
    const fix = reviewFindingDecisionLabel('accept');
    return <View testID={props.testID ?? 'comment-walk'} style={styles.lead}>
        <View style={styles.leadWords}>
            <Text variant="body" emphasis="semiBold">{open > 0 ? t('reviewOneByOne.comments.open', { count: open }) : t('reviewOneByOne.comments.allLookedAt')}</Text>
            <Text variant="body" style={styles.quiet}>{props.recipient ? t('reviewOneByOne.comments.hint', { source, fix, agent: props.recipient.label }) : t('reviewOneByOne.comments.hintNobody', { source, fix })}</Text>
        </View>
        {open > 0 || chosen ? <RoundButton testID="comment-walk:open" size="small" display="secondary" title={t('reviewOneByOne.open')}
            leading={<Icon name="stack" size={ICON_SIZE.xs} color={theme.colors.text.primary} />} onPress={() => setWalk(comments.filter(({ id }) => !answers.sent.has(id)))} /> : null}
        <PageModalPortal><CustomModal visible={walk !== null} onClose={close} config={{ id: 'comment-walk', type: 'custom', component: WalkStage,
            props: { children: walk ? <WalkCards {...props} comments={walk} answers={answers} onAnswers={setAnswers} onClose={close} /> : null },
            accessibilityLabel: t('reviewOneByOne.comments.title'), chrome: { kind: 'stage', title: t('reviewOneByOne.comments.title'), testID: 'comment-walk:stage' } }} /></PageModalPortal>
    </View>;
}

/** The page the walk stands on, over the one it was opened from. */
function WalkStage(props: Readonly<{ children?: React.ReactNode }>) {
    const insets = useWindowSafeAreaInsets();
    const phone = useDeviceType() === 'phone';
    return <NavigationTitleChromeProvider showsTitle={false}>
        <View style={[styles.stage, phone ? styles.phoneStage : null, { paddingTop: insets.top, ...(!phone && insets.bottom > 0 ? { paddingBottom: insets.bottom } : {}) }]}>{props.children}</View>
    </NavigationTitleChromeProvider>;
}

function WalkCards(props: CommentWalkProps & Readonly<{
    answers: Answers;
    onAnswers: React.Dispatch<React.SetStateAction<Answers>>;
    onClose: () => void;
}>) {
    const { answers, comments, onAnswers, onClose, onFix, sourceName: source } = props;
    const byId = React.useMemo(() => new Map(comments.map(comment => [comment.id, comment])), [comments]);
    const findings = React.useMemo(() => comments.map(commentFinding), [comments]);
    const rows = React.useMemo(() => findings.map((finding): ReviewWalkRow => ({
        rowId: finding.id, finding, reviewers: NO_REVIEWERS, fixed: false, decidable: true, undoDecisionRevision: 1,
        decision: answers.decisions[finding.id] ?? (answers.replies[finding.id] === undefined ? 'undecided' : null),
        decisionEditable: true,
    })), [answers, findings]);
    const acceptedRowIds = React.useMemo(() => rows.flatMap(row => row.decision === 'accept' ? [row.rowId] : []), [rows]);
    const replied = React.useMemo(() => new Set(rows.filter(row => answers.replies[row.rowId] !== undefined).map(row => row.rowId)), [answers.replies, rows]);
    const [sending, setSending] = React.useState(false);
    /** The sentence and which card it belongs to; the message at the end has none. */
    const [failure, setFailure] = React.useState<Readonly<{ rowId: string | null; message: string }> | null>(null);
    const [shown, setShown] = React.useState<string | null>(null);
    const decide = (rowId: string, decision: Decision) => onAnswers(current => ({ ...current, decisions: { ...current.decisions, [rowId]: decision } }));

    const reply = useEventCallback(async (rowId: string, text: string) => {
        setFailure(null);
        const result = await props.onReply(rowId, text).catch(() => null);
        if (result?.status === 'done') {
            // An answer is the newer word on it, so it isn't fixed or left as well.
            onAnswers(current => ({ ...current, replies: { ...current.replies, [rowId]: text }, decisions: without(current.decisions, rowId) }));
            publishPresentationNotice({ key: 'comment-walk:posted', severity: 'info', message: t('reviewOneByOne.comments.posted', { source }) });
            return true;
        }
        const message = result?.message ?? t('errors.unknownError');
        setFailure({ rowId, message });
        if (result?.status === 'uncertain') onAnswers(current => ({ ...current, held: { ...current.held, [rowId]: message } }));
        return false;
    });
    const prepare = React.useCallback(async (rowIds: readonly string[]) => ({
        text: t('reviewOneByOne.comments.ask', { count: rowIds.length, subject: props.subject }), folder: null }), [props.subject]);
    const send = useEventCallback(async (_destination: 'start' | 'elsewhere', rowIds: readonly string[], text: string) => {
        if (!onFix) return false;
        setFailure(null);
        setSending(true);
        const result = await onFix(rowIds, text).catch(() => null).finally(() => setSending(false));
        if (result?.status !== 'done') {
            setFailure({ rowId: null, message: result?.message ?? t('errors.unknownError') });
            return false;
        }
        onAnswers(current => ({ ...current, sent: new Set([...current.sent, ...rowIds]),
            decisions: Object.fromEntries(Object.entries(current.decisions).filter(([id]) => !rowIds.includes(id))) }));
        onClose();
        return true;
    });
    const message = failure?.rowId === shown ? failure.message : shown ? answers.held[shown] : undefined;

    return <ReviewOneByOne title={t('reviewOneByOne.comments.title')} rows={rows}
        comments={{ source, subject: props.subject, recipient: props.recipient, replied, fixable: onFix !== undefined, author: rowId => byId.get(rowId)?.author ?? '',
            replyable: rowId => props.replyUnavailableReason === undefined && answers.held[rowId] === undefined }}
        renderFinding={(rowId, _asking, arrange) => arrange(commentParts(byId.get(rowId)!, props, answers.replies[rowId], onClose))}
        renderAsk={(rowId, onAnswered) => <ReplyField key={rowId} source={source} held={answers.held[rowId] !== undefined}
            onSend={async text => { if (await reply(rowId, text)) onAnswered(); }} />}
        renderSmall={() => null} findingFacts={rowId => shown === rowId && props.replyUnavailableReason ? [props.replyUnavailableReason] : []}
        askable={() => false} talking={() => false} onShow={setShown}
        onDecide={(rowId, decision) => { if (decision !== 'defer') decide(rowId, decision); }}
        onDecideMany={async () => ({ failed: [] })}
        onUndo={async rowId => { onAnswers(current => ({ ...current, decisions: without(current.decisions, rowId) })); return true; }}
        onOpenFinding={() => undefined} onDone={onClose} acceptedRowIds={acceptedRowIds} sendBlocked={!onFix} sending={sending} prepare={prepare} send={send}
        failure={message ? <SurfaceStateCard testID="comment-walk:failure" kind="error" size="line" title={message} /> : null} />;
}

/** The comment's card: who wrote it and what it says, and beside it the lines, the ways to them, and what was answered. */
function commentParts(comment: CommentWalkComment, walk: CommentWalkProps, replied: string | undefined, onClose: () => void) {
    const { title, rest } = splitCommentBody(comment.body);
    const { lines } = comment;
    return {
        untitled: title === null,
        picture: <CommentAuthor comment={comment} source={walk.sourceName} />,
        code: null, verified: null, fix: null, notice: null,
        why: rest ? <MarkdownView markdown={rest} textStyle={styles.body} /> : null,
        more: <>
            {lines?.length && comment.path ? <View style={styles.lines}>
                <ReviewFindingCodeLines path={comment.path} located unifiedDiff={commentDiff(lines)}
                    place={comment.line ? t('reviewOneByOne.comments.line', { line: comment.line }) : undefined} />
            </View> : null}
            <View style={styles.links}>
                {comment.onOpenFile ? <ReviewWalkCardLink testID="review-one:whole-file" icon="file-text" label={t('reviewOneByOne.wholeFile')}
                    onPress={() => { onClose(); comment.onOpenFile?.(); }} /> : null}
                {comment.onOpenSource ? <ReviewWalkCardLink testID="review-one:open-source" icon={<GitPullRequestProviderMark kind={walk.sourceKind ?? null} size={ICON_SIZE.sm} />}
                    label={t('reviewOneByOne.comments.openIn', { source: walk.sourceName })} onPress={comment.onOpenSource} /> : null}
            </View>
            {comment.answers?.map(answer => <View key={answer.id} style={styles.answer}>
                <Text variant="body" emphasis="semiBold">{answer.author}</Text>
                <MarkdownView markdown={answer.body} textStyle={styles.answerText} />
            </View>)}
            {replied === undefined ? null : <View testID="review-one:my-reply" style={styles.mine}><MarkdownView markdown={replied} textStyle={styles.answerText} /></View>}
        </>,
    };
}

function CommentAuthor({ comment, source }: Readonly<{ comment: CommentWalkComment; source: string }>) {
    const { theme } = useUnistyles();
    const narrow = React.useContext(ReviewWalkNarrowContext);
    return <View style={[styles.author, narrow ? styles.authorNarrow : null]}>
        {comment.authorIsBot ? <View style={styles.bot}><Icon name="robot" size={AUTHOR_MARK * 0.62} color={theme.colors.text.secondary} /></View>
            : <Avatar id={`comment:${comment.author}`} monogram={comment.author} size={AUTHOR_MARK} />}
        <View style={styles.authorWords}>
            <Text variant="body" emphasis="semiBold" numberOfLines={1}>{comment.author}</Text>
            <Text variant="micro" numberOfLines={1} style={styles.quiet}>{comment.written ? t('reviewOneByOne.comments.written', { source, time: comment.written }) : t('reviewOneByOne.comments.writtenIn', { source })}</Text>
        </View>
    </View>;
}

/** The answers' place becomes this field. What it takes goes to the place the comment is in, at once. */
function ReplyField(props: Readonly<{ source: string; held: boolean; onSend: (text: string) => Promise<void> }>) {
    const [text, setText] = React.useState('');
    const [sending, setSending] = React.useState(false);
    const started = React.useRef(false);
    const send = useEventCallback((options?: AgentInputSendOptions) => {
        const words = (options?.inputTextOverride ?? text).trim();
        if (words === '' || props.held || started.current) return;
        started.current = true;
        setSending(true);
        void props.onSend(words).finally(() => { started.current = false; setSending(false); });
    });
    const placeholder = t('reviewOneByOne.comments.replyIn', { source: props.source });
    return <View testID="comment-walk:reply">
        <AgentInput value={text} onChangeText={setText} placeholder={placeholder} inputAccessibilityLabel={placeholder} submitAccessibilityLabel={t('common.send')}
            onSend={send} isSending={sending} isSendDisabled={props.held} autocompleteKinds={NO_SUGGESTIONS} autocompleteSuggestions={noSuggestions}
            engineControls="none" messageHistory="none" panelPresentation="embedded" controlPreset="compact" allowPlacementCustomization={false} />
    </View>;
}

const NO_SUGGESTIONS: React.ComponentProps<typeof AgentInput>['autocompleteKinds'] = [];
const noSuggestions = async () => [];

/** The lines as the code view reads them: each side counts its own. */
function commentDiff(lines: NonNullable<CommentWalkComment['lines']>): string {
    const before = lines.filter(line => line.kind !== 'added'), after = lines.filter(line => line.kind !== 'removed');
    const start = lines[0]!.number;
    return [`@@ -${before[0]?.number ?? start},${before.length} +${after[0]?.number ?? start},${after.length} @@`,
        ...lines.map(line => `${line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' '}${line.text}`)].join('\n');
}

const AUTHOR_MARK = 34;

const styles = StyleSheet.create((theme) => ({
    lead: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    leadWords: { flex: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary },
    stage: { flex: 1, width: '100%', backgroundColor: theme.colors.surface.base },
    phoneStage: { backgroundColor: theme.colors.background.canvas },
    author: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, paddingHorizontal: theme.space.s24, paddingTop: theme.space.s24 },
    // The words under it start here in a narrow card.
    authorNarrow: { paddingHorizontal: 18 },
    authorWords: { flex: 1, minWidth: 0 },
    bot: { width: AUTHOR_MARK, height: AUTHOR_MARK, borderRadius: AUTHOR_MARK / 2, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.inset },
    body: { ...Typography.variant('heading', 'regular'), color: theme.colors.text.secondary },
    lines: { borderRadius: 12, overflow: 'hidden', backgroundColor: theme.colors.surface.inset },
    links: { gap: theme.space.s2 },
    answer: { gap: theme.space.s2 },
    answerText: { ...Typography.variant('body'), color: theme.colors.text.primary },
    mine: { alignSelf: 'flex-end', maxWidth: '88%', paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s8, borderRadius: 14, backgroundColor: theme.colors.surface.inset },
}));
