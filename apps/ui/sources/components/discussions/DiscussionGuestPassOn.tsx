import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useRouter, type Href } from 'expo-router';
import { HAPPIER_STATE_LINE_METRICS } from '@happier-dev/plugin-ui/presentation';
import type { DiscussionAudiencePreviewV1 } from '@happier-dev/protocol/discussions/participants';

import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { useArtifactTitleProjections } from '@/components/artifacts/useArtifactTitleProjections';
import { ApprovalDecisionBar } from '@/components/approvals/ApprovalDecisionBar';
import { useAttachmentsUploadConfig } from '@/components/sessions/attachments/useAttachmentsUploadConfig';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { SafeExpoImage } from '@/components/ui/media/SafeExpoImage';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { ReplyQuote } from '@/components/ui/text/ReplyQuote';
import { Text } from '@/components/ui/text/Text';
import { encodeBase64 } from '@/encryption/base64';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { DiscussionRepository } from '@/sync/ops/discussions/discussionRepository';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { useDiscussionReviewedAudience } from './discussionAudience';
import { DiscussionAudienceLine } from './DiscussionAudienceLine';
import { DiscussionDraftFrame } from './DiscussionDraftFrame';
import { discussionFailureLabel } from './discussionFailureLabel';
import { listDiscussionGuestPassOnDestinations, type DiscussionGuestPassOnDraft } from './discussionGuestReply';
import { loadDiscussionGuestPassOnPictures, type DiscussionGuestPassOnPicture } from './discussionGuestPassOnPhoto';
import { DiscussionRowMark } from './discussionRowContent';
import { useOpenDiscussion } from './useOpenDiscussion';
import { useWritableDiscussions } from './useWritableDiscussions';

const FACE_PX = 26;

/** One guest's words on their way into a Discussion: the choice is made in the review, the yes is given where they go. */
type GuestPassOn = Readonly<{
    draft: DiscussionGuestPassOnDraft;
    review: Readonly<{ artifactId: string }>;
    kept: boolean;
}>;

/** Held only while the App is open. Nothing has been sent, and the review still has the words. */
const passOns = new Map<string, GuestPassOn>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const passOnKey = (scope: ServerAccountScope, discussionId: string) => JSON.stringify([scope.serverId, scope.accountId, discussionId]);

function setGuestPassOn(key: string, next: GuestPassOn | null): void {
    if (next) passOns.set(key, next); else passOns.delete(key);
    for (const listener of listeners) listener();
}

export function offerGuestPassOn(scope: ServerAccountScope, discussionId: string, passOn: Omit<GuestPassOn, 'kept'>): void {
    setGuestPassOn(passOnKey(scope, discussionId), { ...passOn, kept: false });
}

/** Where the words may go: the person's own Discussions they can post in, never the review itself. The chosen one opens. */
export function GuestPassOnDestinations(props: Readonly<{
    account: ServerAccountScope;
    draft: DiscussionGuestPassOnDraft;
    onChoose: (discussionId: string) => void;
}>) {
    const { openDiscussion } = useOpenDiscussion({ address: { serverId: props.account.serverId }, observeActiveKey: false });
    const { scope, discussions, status } = useWritableDiscussions(props.account);
    const choices = listDiscussionGuestPassOnDestinations(props.draft, props.account.serverId, discussions);
    if (!scope || choices.length === 0) {
        const settled = scope !== null && status !== 'idle' && status !== 'loading';
        return <Item rowRole="menu" mode="info" showChevron={false} showDivider={false} loading={!settled}
            title={settled ? t('session.collaboration.discussion.passOn.nowhere') : t('common.loading')} />;
    }
    return <>{choices.map(row => <Item key={row.id} testID={`discussion-pass-on-to:${row.id}`} rowRole="menu" showChevron={false} showDivider={false}
        icon={<DiscussionRowMark discussion={row} viewerScope={scope} showKindMark slotSize={20} markSize={16} />}
        title={row.title!.trim()} onPress={() => { props.onChoose(row.id); openDiscussion(row.id, row.title!.trim()); }} />)}</>;
}

/** The guest's face, name and mark: a name nobody has checked, so it is always followed by "Guest". */
export function GuestFace(props: Readonly<{ name: string | null; size: number; testID?: string }>) {
    const name = props.name ?? t('teams.role.guest');
    return <Avatar id={`guest:${name}`} monogram={name} size={props.size} testID={props.testID} />;
}

export function GuestMark(props: Readonly<{ testID?: string }>) {
    return <View testID={props.testID}><StatusPill variant="neutral" hideDot labelVariant="phrase" label={t('teams.role.guest')} /></View>;
}

type PostGuestPassOn = (passOn: DiscussionGuestPassOnDraft, audience: DiscussionAudiencePreviewV1) => Promise<Readonly<{ ok: true }> | Readonly<{ ok: false; errorCode: string }>>;

/** At the end of the thread, over the free message field: a guest's words that only this person sees until they pass them on. */
export function DiscussionGuestPassOnCard(props: Readonly<{
    scope: ServerAccountScope;
    accountLifetime: ServerAccountScopeLifetime;
    discussionId: string;
    repository: DiscussionRepository;
    outset: number;
    post: PostGuestPassOn;
}>) {
    const key = passOnKey(props.scope, props.discussionId);
    const passOn = React.useSyncExternalStore(subscribe, () => passOns.get(key) ?? null, () => null);
    // What was kept is said once, where it was decided.
    React.useEffect(() => () => { if (passOns.get(key)?.kept) setGuestPassOn(key, null); }, [key]);
    if (!passOn) return null;
    return passOn.kept ? <KeptLine passOn={passOn} scope={props.scope} accountLifetime={props.accountLifetime} />
        : <WaitingCard key={passOn.draft.localId} {...props} passOn={passOn} onSettled={next => setGuestPassOn(key, next)} />;
}

function WaitingCard(props: React.ComponentProps<typeof DiscussionGuestPassOnCard> & Readonly<{ passOn: GuestPassOn; onSettled: (next: GuestPassOn | null) => void }>) {
    const phone = useDeviceType() === 'phone';
    const { passOn, repository, discussionId, scope, onSettled } = props;
    const { draft } = passOn;
    const readAudience = React.useCallback((signal: AbortSignal) => repository.participants(discussionId, signal, true), [discussionId, repository]);
    const { audience, retry } = useDiscussionReviewedAudience({ subject: draft.localId, readAudience, requirePreview: true });
    // The link's question and the photos the guest marked, and no others, read on this device; they go up only with Pass on.
    const { maxFileBytes } = useAttachmentsUploadConfig(scope);
    const settled = React.useRef({ passOn, onSettled }); settled.current = { passOn, onSettled };
    const { marks, pictures, askedByLinkAt } = draft;
    const reading = pictures.kind === 'loading';
    const { artifactId } = passOn.review;
    React.useEffect(() => {
        if (!reading) return;
        const controller = new AbortController();
        void loadDiscussionGuestPassOnPictures({ scope, artifactId, marks, askedByLinkAt, maxFileBytes, signal: controller.signal }).then(read => {
            const { passOn: current, onSettled: settle } = settled.current;
            if (controller.signal.aborted) return;
            settle({ ...current, draft: { ...current.draft, pictures: read,
                ...(read.kind === 'ready' && read.question !== undefined ? { question: read.question } : {}) } });
        });
        return () => controller.abort();
    }, [artifactId, askedByLinkAt, marks, maxFileBytes, reading, scope]);
    const readAgain = () => onSettled({ ...passOn, draft: { ...draft, pictures: { kind: 'loading' } } });
    const canPass = audience.status === 'ready' && pictures.kind === 'ready';
    const [sending, setSending] = React.useState(false);
    const [problem, setProblem] = React.useState<string | null>(null);
    const send = async () => {
        if (sending || !canPass || audience.status !== 'ready') return;
        setSending(true);
        setProblem(null);
        const result = await props.post(draft, audience.preview).catch(() => ({ ok: false as const, errorCode: 'request_failed' }));
        setSending(false);
        if (result.ok) return onSettled(null);
        setProblem(discussionFailureLabel(result.errorCode));
        // Who can read it now has to be seen before the next press.
        if (result.errorCode === 'discussion_audience_changed') retry();
    };
    return <DiscussionDraftFrame testID="discussion-guest-pass-on" outset={props.outset} head={<>
        <GuestFace name={draft.guestName} size={FACE_PX} />
        <Text variant="label" emphasis="semiBold" numberOfLines={1} style={styles.name}>{draft.guestName ?? t('teams.role.guest')}</Text>
        {draft.guestName ? <GuestMark /> : null}
        <ReviewSentence words={t('session.collaboration.discussion.passOn.wroteOn')} passOn={passOn} scope={scope} accountLifetime={props.accountLifetime} />
    </>}>
        <View style={styles.words}>
            {draft.question ? <ReplyQuote kind="message" source={{ state: 'available', label: t('session.collaboration.pane.you'), text: draft.question }} /> : null}
            <Text testID="discussion-guest-pass-on-words" variant="body" style={styles.said}>{draft.words}</Text>
        </View>
        {pictures.kind === 'loading' ? marks.length > 0 ? <View style={styles.pictures}><View style={[styles.picture, styles.reading]}><ActivitySpinner accessibilityLabel={t('common.loading')} /></View></View> : null
            : pictures.kind === 'unavailable' ? <View style={styles.flush}><SurfaceStateCard testID="discussion-guest-pass-on-picture-problem" size="line" kind="error"
                title={discussionFailureLabel(pictures.errorCode)} action={{ label: t('common.retry'), onPress: readAgain }} /></View>
                : pictures.pictures.length > 0 ? <View style={styles.pictures}>{pictures.pictures.map((picture, index) =>
                    <MarkedPicture key={index} picture={picture} label={t('session.collaboration.discussion.passOn.picture')} />)}</View> : null}
        {problem ? <View style={styles.flush}><SurfaceStateCard testID="discussion-guest-pass-on-problem" size="line" kind="error" title={problem} /></View> : null}
        <View style={phone ? styles.stacked : styles.line}>
            <View style={[styles.readers, styles.flush]}>
                <DiscussionAudienceLine testID="discussion-guest-pass-on-readers" audience={audience} viewerAccountId={scope.accountId} onRetry={retry} />
            </View>
            <ApprovalDecisionBar size={phone ? 'normal' : 'small'} quiet="rejectSecondary" primaryFills layout="inline" disabled={sending}
                approve={{ label: t(sending ? 'session.collaboration.discussion.passOn.sending' : 'session.collaboration.discussion.passOn.send'),
                    testID: 'discussion-guest-pass-on-send', disabled: !canPass, onPress: () => { void send(); } }}
                reject={{ label: t('session.collaboration.discussion.passOn.keep'), testID: 'discussion-guest-pass-on-keep',
                    onPress: () => onSettled({ ...passOn, kept: true }) }} />
        </View>
    </DiscussionDraftFrame>;
}

function MarkedPicture({ picture, label }: Readonly<{ picture: DiscussionGuestPassOnPicture; label: string }>) {
    const source = React.useMemo(() => ({ uri: `data:${picture.mediaType};base64,${encodeBase64(picture.source.bytes)}` }), [picture]);
    return <SafeExpoImage testID="discussion-guest-pass-on-picture" source={source} contentFit="cover" accessibilityLabel={label} style={styles.picture} />;
}

function KeptLine({ passOn, scope, accountLifetime }: Readonly<{ passOn: GuestPassOn; scope: ServerAccountScope; accountLifetime: ServerAccountScopeLifetime }>) {
    const { theme } = useUnistyles();
    return <View testID="discussion-guest-pass-on-kept" accessibilityLiveRegion="polite" style={styles.kept}>
        <Icon name="lock" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
        <ReviewSentence words={t('session.collaboration.discussion.passOn.kept', { name: passOn.draft.guestName ?? t('teams.role.guest') })}
            passOn={passOn} scope={scope} accountLifetime={accountLifetime} />
    </View>;
}

/** A sentence that ends in the thing the guest wrote on; it opens the review at their words. */
function ReviewSentence(props: Readonly<{ words: string; passOn: GuestPassOn; scope: ServerAccountScope; accountLifetime: ServerAccountScopeLifetime }>) {
    const router = useRouter();
    const { review, draft } = props.passOn;
    const artifactIds = React.useMemo(() => [review.artifactId], [review.artifactId]);
    const title = useArtifactTitleProjections(props.scope, artifactIds, true, undefined, props.accountLifetime)[0] ?? t('artifacts.untitled');
    return <View style={styles.sentence}>
        <Text variant="label" style={styles.quiet}>{props.words}</Text>
        <TextLinkButton testID="discussion-guest-pass-on-review" presentation="inline" size="label" label={title}
            onPress={() => router.push(artifactViewRoute(review.artifactId, { serverId: props.scope.serverId, thread: draft.source.messageId }) as Href)} />
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    name: { flexShrink: 1 },
    sentence: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: theme.space.s4, flexShrink: 1 },
    words: { gap: theme.space.s4 },
    said: { lineHeight: 22 },
    // A state line keeps its own side room; here its mark stands under the words.
    flush: { marginHorizontal: -HAPPIER_STATE_LINE_METRICS.paddingHorizontalPx },
    pictures: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8, maxWidth: 420 },
    // A third of the row, so one marked photo stands as large as each of three; a fourth starts the next row.
    picture: { width: '31%', aspectRatio: 1, borderRadius: 10, backgroundColor: theme.colors.surface.inset },
    reading: { alignItems: 'center', justifyContent: 'center' },
    line: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    stacked: { gap: theme.space.s8 },
    // Holds its line while the readers are read, so the buttons stay where they are.
    readers: { flexGrow: 1, flexShrink: 1, minHeight: theme.space.s20, justifyContent: 'center' },
    quiet: { flexShrink: 1, color: theme.colors.text.secondary },
    kept: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, marginTop: theme.space.s12 },
}));
