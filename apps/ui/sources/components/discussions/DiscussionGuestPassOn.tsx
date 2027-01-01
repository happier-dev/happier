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
import type { DiscussionGuestPassOnSelection } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import type { DiscussionRepository } from '@/sync/ops/discussions/discussionRepository';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { useDiscussionReviewedAudience } from './discussionAudience';
import { DiscussionAudienceLine } from './DiscussionAudienceLine';
import { DiscussionDraftFrame } from './DiscussionDraftFrame';
import { discussionFailureLabel } from './discussionFailureLabel';
import { discussionGuestPassOnDestinationRefusal, listDiscussionGuestPassOnDestinations, type DiscussionGuestPassOnDraft, type PassOnDestination } from './discussionGuestReply';
import { loadDiscussionGuestPassOnPictures, type DiscussionGuestPassOnPicture } from './discussionGuestPassOnPhoto';
import { DiscussionRowMark } from './discussionRowContent';
import { useDiscussionGuestPassOnDraft } from './useDiscussionDraft';
import { useOpenDiscussion } from './useOpenDiscussion';
import { useWritableDiscussions } from './useWritableDiscussions';

const FACE_PX = 26;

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
    destination: PassOnDestination;
    outset: number;
    post: PostGuestPassOn;
}>) {
    const { selection, clear, flush } = useDiscussionGuestPassOnDraft(props.scope, props.discussionId);
    // What was kept is said once, where it was decided.
    const [kept, setKept] = React.useState<DiscussionGuestPassOnSelection | null>(null);
    if (!selection) return kept ? <KeptLine selection={kept} scope={props.scope} accountLifetime={props.accountLifetime} /> : null;
    return <WaitingCard key={selection.localId} {...props} selection={selection} flush={flush}
        onSent={() => { clear(selection.localId); setKept(null); }}
        onKeep={() => { clear(selection.localId); setKept(selection); }} />;
}

function WaitingCard(props: React.ComponentProps<typeof DiscussionGuestPassOnCard> & Readonly<{
    selection: DiscussionGuestPassOnSelection;
    flush: () => Promise<void>;
    onSent: () => void;
    onKeep: () => void;
}>) {
    const phone = useDeviceType() === 'phone';
    const { selection, repository, discussionId, scope } = props;
    const refusal = discussionGuestPassOnDestinationRefusal(selection, props.destination);
    const readAudience = React.useCallback((signal: AbortSignal) => repository.participants(discussionId, signal, true), [discussionId, repository]);
    const { audience, retry } = useDiscussionReviewedAudience({ subject: selection.localId, readAudience, requirePreview: true });
    const { maxFileBytes } = useAttachmentsUploadConfig(scope);
    const { marks, artifactId, askedByLinkAt } = selection;
    // The card reopens the existing signed-in artifact using the captured pins and their stable attachment IDs.
    const [pictures, setPictures] = React.useState<DiscussionGuestPassOnDraft['pictures']>(() => (
        marks.length > 0 || askedByLinkAt !== undefined ? { kind: 'loading' } : { kind: 'ready', pictures: [] }
    ));
    const reading = pictures.kind === 'loading';
    React.useEffect(() => {
        if (!reading) return;
        const controller = new AbortController();
        void loadDiscussionGuestPassOnPictures({ scope, artifactId, marks, askedByLinkAt, maxFileBytes, signal: controller.signal }).then(read => {
            if (!controller.signal.aborted) setPictures(read);
        });
        return () => controller.abort();
    }, [artifactId, askedByLinkAt, marks, maxFileBytes, reading, scope]);
    const draft: DiscussionGuestPassOnDraft = pictures.kind === 'ready' && pictures.question !== undefined
        ? { ...selection, pictures, question: pictures.question } : { ...selection, pictures };
    const canPass = refusal === null && audience.status === 'ready' && pictures.kind === 'ready';
    const [sending, setSending] = React.useState(false);
    const [problem, setProblem] = React.useState<string | null>(null);
    const send = async () => {
        if (sending || !canPass || audience.status !== 'ready') return;
        setSending(true);
        setProblem(null);
        const result = await props.flush().then(() => props.accountLifetime.isCurrent()
            ? props.post(draft, audience.preview) : { ok: false as const, errorCode: 'discussion_read_denied' })
            .catch(() => ({ ok: false as const, errorCode: 'request_failed' }));
        setSending(false);
        if (result.ok) return props.onSent();
        setProblem(discussionFailureLabel(result.errorCode));
        // Who can read it now has to be seen before the next press.
        if (result.errorCode === 'discussion_audience_changed') retry();
    };
    const problemLabel = refusal === null ? problem : discussionFailureLabel(refusal);
    return <DiscussionDraftFrame testID="discussion-guest-pass-on" outset={props.outset} head={<>
        <GuestFace name={draft.guestName} size={FACE_PX} />
        <Text variant="label" emphasis="semiBold" numberOfLines={1} style={styles.name}>{draft.guestName ?? t('teams.role.guest')}</Text>
        {draft.guestName ? <GuestMark /> : null}
        <ReviewSentence words={t('session.collaboration.discussion.passOn.wroteOn')} selection={selection} scope={scope} accountLifetime={props.accountLifetime} />
    </>}>
        <View style={styles.words}>
            {draft.question ? <ReplyQuote kind="message" source={{ state: 'available', label: t('session.collaboration.pane.you'), text: draft.question }} /> : null}
            <Text testID="discussion-guest-pass-on-words" variant="body" style={styles.said}>{draft.words}</Text>
        </View>
        {pictures.kind === 'loading' ? marks.length > 0 ? <View style={styles.pictures}><View style={[styles.picture, styles.reading]}><ActivitySpinner accessibilityLabel={t('common.loading')} /></View></View> : null
            : pictures.kind === 'unavailable' ? <View style={styles.flush}><SurfaceStateCard testID="discussion-guest-pass-on-picture-problem" size="line" kind="error"
                title={discussionFailureLabel(pictures.errorCode)} action={{ label: t('common.retry'), onPress: () => setPictures({ kind: 'loading' }) }} /></View>
                : pictures.pictures.length > 0 ? <View style={styles.pictures}>{pictures.pictures.map((picture, index) =>
                    <MarkedPicture key={index} picture={picture} label={t('session.collaboration.discussion.passOn.picture')} />)}</View> : null}
        {problemLabel ? <View style={styles.flush}><SurfaceStateCard testID="discussion-guest-pass-on-problem" size="line" kind="error" title={problemLabel} /></View> : null}
        <View style={phone ? styles.stacked : styles.line}>
            <View style={[styles.readers, styles.flush]}>
                <DiscussionAudienceLine testID="discussion-guest-pass-on-readers" audience={audience} viewerAccountId={scope.accountId} onRetry={retry} />
            </View>
            <ApprovalDecisionBar size={phone ? 'normal' : 'small'} quiet="rejectSecondary" primaryFills layout="inline" disabled={sending}
                approve={{ label: t(sending ? 'session.collaboration.discussion.passOn.sending' : 'session.collaboration.discussion.passOn.send'),
                    testID: 'discussion-guest-pass-on-send', disabled: !canPass, onPress: () => { void send(); } }}
                reject={{ label: t('session.collaboration.discussion.passOn.keep'), testID: 'discussion-guest-pass-on-keep',
                    onPress: props.onKeep }} />
        </View>
    </DiscussionDraftFrame>;
}

function MarkedPicture({ picture, label }: Readonly<{ picture: DiscussionGuestPassOnPicture; label: string }>) {
    const source = React.useMemo(() => ({ uri: `data:${picture.mediaType};base64,${encodeBase64(picture.source.bytes)}` }), [picture]);
    return <SafeExpoImage testID="discussion-guest-pass-on-picture" source={source} contentFit="cover" accessibilityLabel={label} style={styles.picture} />;
}

function KeptLine({ selection, scope, accountLifetime }: Readonly<{ selection: DiscussionGuestPassOnSelection; scope: ServerAccountScope; accountLifetime: ServerAccountScopeLifetime }>) {
    const { theme } = useUnistyles();
    return <View testID="discussion-guest-pass-on-kept" accessibilityLiveRegion="polite" style={styles.kept}>
        <Icon name="lock" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
        <ReviewSentence words={t('session.collaboration.discussion.passOn.kept', { name: selection.guestName ?? t('teams.role.guest') })}
            selection={selection} scope={scope} accountLifetime={accountLifetime} />
    </View>;
}

/** A sentence that ends in the thing the guest wrote on; it opens the review at their words. */
function ReviewSentence(props: Readonly<{ words: string; selection: DiscussionGuestPassOnSelection; scope: ServerAccountScope; accountLifetime: ServerAccountScopeLifetime }>) {
    const router = useRouter();
    const { artifactId, source } = props.selection;
    const artifactIds = React.useMemo(() => [artifactId], [artifactId]);
    const title = useArtifactTitleProjections(props.scope, artifactIds, true, undefined, props.accountLifetime)[0] ?? t('artifacts.untitled');
    return <View style={styles.sentence}>
        <Text variant="label" style={styles.quiet}>{props.words}</Text>
        <TextLinkButton testID="discussion-guest-pass-on-review" presentation="inline" size="label" label={title}
            onPress={() => router.push(artifactViewRoute(artifactId, { serverId: props.scope.serverId, thread: source.messageId }) as Href)} />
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
