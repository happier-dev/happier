import type { ArtifactRevisionV1, CanvasNodeRefV1 } from '@happier-dev/plugin-sdk/resources';
/**
 * Working on a Design together (Lab 3): who is here, comments pinned to layers, and agent edit proposals.
 *
 * Presence is the server's pushed room snapshot (`watchPresence`), shown as a stack; nothing here polls or keeps a
 * timer. Comments are Discussion threads anchored to a layer of a frame (`CanvasNodeRefV1`): an avatar pin on the
 * layer opens its thread; Tell the agent hands the note to a Session and writes nothing to the Discussion. A proposal (`CanvasEditProposalV1`) is reviewed
 * before and after, side by side or with a slider; only a person decides it, through `proposals/decide`, and a
 * proposal made against an older revision can be declined or sent back, never accepted.
 */
import { flushSync } from 'react-dom';
import { Fragment, createContext, useCallback, useContext, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { CanvasCommentReplyInputV1Schema, CanvasDiscussionNoteV1Schema, isPluginActionApprovalRequestCreated, type CanvasDiscussionNoteV1, type DiscussionOpenedMessageV1 } from '@happier-dev/plugin-sdk/actions';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { ActionSessionAddressV1Schema, type ActionSessionAddressV1 } from '@happier-dev/plugin-sdk/sessions';
import { isRecord } from '@happier-dev/plugin-sdk';
import type { ArtifactReviewAnchorV1, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import type { DesignFeedbackDraftDevice, DesignProposalAskSubmission } from './designMarkupDrafts.js';
import { buildComposerExpressionAttachmentV1, DISCUSSION_QUICK_REACTIONS, formatExpressionFallbackV1, pluginJsonValuesEqual, readDiscussionMessageExpressionV1, type DiscussionMessagePartV1 } from '@happier-dev/plugin-sdk/protocol';
import { HappierPictureComparison, type HappierPictureComparisonColors, type HappierPictureComparisonSide } from '@happier-dev/plugin-ui/components';
import { messageReactionKey } from '@happier-dev/plugin-ui/data';
import { resolveMessageReactionToggle, summarizeMessageReactions, usePostedGif, type PostedGifResolution } from '@happier-dev/plugin-ui/data';

import { designLayerLocation, editDesignWorkLayers, type DesignLayerEditV1, type DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import { designMarkupApprovalInbox, readableDesignMessage, readDesignHandoff, type DesignHandoff, type DesignMarkupApprovalObservation } from '../designMessages.js';
import { DesignFramePreview, designPreviewViewport, type DesignPanelPreview } from '../designPanelCard.js';
import { useDesignCommentShortcodes, type ReadDesignCommentShortcodes } from './designCommentShortcodes.js';
import { Segmented } from './designEffectControls.js';
import { DesignIcon } from './designIcons.js';
import { DesignMenu } from './DesignMenu.js';
import { DesignPreviousLinkReviews, type DesignLinkReviewHistoryEntry } from './designLinkReviewHistory.js';
import { designLayerName } from './designWorkProjection.js';
import { say, sayCount } from '../designText.js';

/* ───────── presence ───────── */

export type DesignPresenceViewer = Readonly<{ id: string; name: string; initials: string; color: string; avatarUrl: string | null; typing: boolean }>;

type PresenceAccount = Readonly<{ accountId: string; name?: string | null; firstName?: string | null; lastName?: string | null; username?: string | null; avatarUrl?: string | null }>;
/** The pushed room snapshot as the host delivers it (`PluginUiPresenceSnapshotV1`); null before the first push. */
export type DesignPresenceSnapshot = Readonly<{ state: 'active' | 'withdrawn'; viewers: readonly Readonly<{ account: PresenceAccount; typing: boolean }>[] }> | null;

export function createDesignPresenceStore() {
    let viewers: readonly DesignPresenceViewer[] = [];
    const listeners = new Set<() => void>();
    return {
        getSnapshot: () => viewers,
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        set(next: readonly DesignPresenceViewer[]) {
            viewers = next;
            for (const listener of listeners) listener();
        },
    };
}

export const DesignPresenceSource = createContext<ReturnType<typeof createDesignPresenceStore> | null>(null);
const subscribeToStaticSnapshot = () => () => {};

const AVATAR_COLORS = ['#E0567C', '#2BA88A', '#E0862D', '#7C6CF2', '#3D8BD9', '#B5653C'];

/** The two letters and the color that stand for a person without a photo: always the same ones for the same person. */
export function designFace(id: string, name: string): Readonly<{ initials: string; color: string }> {
    let hash = 0;
    for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) | 0;
    return { initials: name.split(/\s+/u).map((part) => part[0] ?? '').join('').slice(0, 2).toUpperCase(),
        color: AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length]! };
}

/** People in the room, the viewer excluded; a withdrawn room (access revoked) shows nobody. */
export function designPresenceViewers(snapshot: DesignPresenceSnapshot, selfAccountId: string | null): readonly DesignPresenceViewer[] {
    if (!snapshot || snapshot.state !== 'active') return [];
    return snapshot.viewers.filter(({ account }) => account.accountId !== selfAccountId).map(({ account, typing }) => {
        const name = account.name || [account.firstName, account.lastName].filter(Boolean).join(' ') || account.username || say('plugins.design.ui.happierMember', 'Happier member');
        return { id: account.accountId, name, ...designFace(account.accountId, name), avatarUrl: account.avatarUrl ?? null, typing };
    });
}

/** A person's photo; the initials stand in when it can't load. */
function DesignFace({ avatarUrl, initials }: { avatarUrl?: string | null; initials: string }) {
    const [failedUrl, setFailedUrl] = useState<string | null>(null);
    return avatarUrl && avatarUrl !== failedUrl ? <img alt="" src={avatarUrl} onError={() => setFailedUrl(avatarUrl)} /> : <>{initials}</>;
}

/** The room as a stack: up to four faces, then +N; the agent the viewer sees acting joins at the end. */
export function DesignPresenceStack(props: { viewers: readonly DesignPresenceViewer[]; agentName?: string | null; reconnecting?: boolean }) {
    const source = useContext(DesignPresenceSource);
    const viewers = useSyncExternalStore(source?.subscribe ?? subscribeToStaticSnapshot, source?.getSnapshot ?? (() => props.viewers));
    const shown = viewers.slice(0, 4);
    const more = viewers.length - shown.length;
    if (!shown.length && !props.agentName) return null;
    return (
        <span className={`dce-pres${props.reconnecting ? ' stale' : ''}`} role="group" aria-label={say('plugins.design.ui.hereNow', 'Here now: {people}', { people: [...viewers.map((viewer) => viewer.name), ...(props.agentName ? [props.agentName] : [])].join(', ') })}>
            {shown.map((viewer) => (
                <span key={viewer.id} className="dce-av" style={{ background: viewer.color }} title={viewer.name}>
                    <DesignFace avatarUrl={viewer.avatarUrl} initials={viewer.initials} />
                </span>
            ))}
            {more > 0 ? <span className="dce-av more">+{more}</span> : null}
            {props.agentName ? <span className="dce-av agent" title={props.agentName}><DesignIcon name="sparkle" size={12} /></span> : null}
        </span>
    );
}

/* ───────── comments ───────── */

export type DesignCommentAuthor = Readonly<{ name: string; initials: string; color: string; agent: boolean; relation?: string; avatarUrl?: string }>;
export type DesignCommentExpression = NonNullable<ReturnType<typeof readDiscussionMessageExpressionV1>>;
type MutateDiscussionReaction = NonNullable<PluginUiHostApi['mutateDiscussionReaction']>;
export type DesignReactionChange = Parameters<MutateDiscussionReaction>[0]['change'];
export type DesignCommentPart = Readonly<{
    text: string;
    expression?: DesignCommentExpression;
    expressionItemType?: DesignDraftExpression['expressionItemType'];
}>;
type DesignDraftExpression = DesignCommentExpression & Readonly<{
    expressionItemType?: Parameters<typeof buildComposerExpressionAttachmentV1>[3];
}>;
export type DesignCommentDraft = Readonly<{ text: string; expressions?: readonly DesignDraftExpression[]; linkReplyTo?: string }>;
export type DesignCommentInput = string | DesignCommentDraft;

type ResolvedCommentPackAsset = Readonly<{
    dataUrl?: string;
    openPack?: (control: Element) => void;
}>;

type DesignCommentExpressionPick = Awaited<ReturnType<NonNullable<PluginUiHostApi['openExpressionPicker']>>>;

export type DesignCommentExpressionHost = Readonly<{
    resolvePackAsset?: (
        ref: Extract<DesignCommentExpression, { kind: 'pack_asset' }>,
        includePackAction: boolean,
    ) => Promise<ResolvedCommentPackAsset | null>;
    resolveLinkedGif?: (
        ref: Extract<DesignCommentExpression, { kind: 'linked_gif' }>,
        options: Readonly<{ consent: boolean; signal: AbortSignal }>,
    ) => Promise<PostedGifResolution>;
    postedGifAvailability?: Readonly<{
        current(): number | undefined;
        subscribe(listener: () => void): () => void;
    }>;
    openExpressionPicker?: (signal: AbortSignal, mode?: 'react') => Promise<DesignCommentExpressionPick>;
    readQuickReactions?: (signal: AbortSignal) => Promise<readonly DesignCommentReaction['reaction'][] | undefined>;
    recordQuickReaction?: (reaction: DesignCommentReaction['reaction']) => Promise<void>;
    suggestExpressions?: ReadDesignCommentShortcodes;
    mutateDiscussionReaction?: MutateDiscussionReaction;
}>;

/** Builds canonical Discussion message parts from either plain text or a rich draft with expressions. */
export function buildDesignCommentParts(draft: DesignCommentInput, localId?: string): readonly DiscussionMessagePartV1[] {
    if (typeof draft === 'string') {
        const trimmed = draft.trim();
        return trimmed ? [{ t: 'text', text: trimmed }] : [];
    }
    const parts: DiscussionMessagePartV1[] = [];
    const trimmed = draft.text.trim();
    // Readers join the parts as they are; without this space a sticker's name runs into the last word.
    if (trimmed) parts.push({ t: 'text', text: draft.expressions?.length ? `${trimmed} ` : trimmed });
    for (const [index, { expressionItemType, ...expression }] of (draft.expressions ?? []).entries()) {
        const typeLabel = expression.kind === 'linked_gif' ? 'GIF' : say('plugins.design.ui.expression', 'Expression');
        parts.push({
            t: 'expression',
            attachment: buildComposerExpressionAttachmentV1(expression, `expr-${index}-${localId ?? globalThis.crypto.randomUUID()}`, typeLabel, expressionItemType),
        });
    }
    return parts;
}

/** The expressions a kept note holds, without the instance ids each saving makes anew. */
function readStoredDraftExpressions(parts: unknown): readonly DesignDraftExpression[] {
    const stored = CanvasCommentReplyInputV1Schema.shape.content.safeParse({ v: 1, parts });
    return stored.success ? stored.data.parts.flatMap(part => {
        const expression = readDiscussionMessageExpressionV1(part);
        if (!expression) return [];
        const expressionItemType = part.t === 'expression' ? part.attachment.presentation.expressionItemType : undefined;
        return [expressionItemType ? { ...expression, expressionItemType } : expression];
    }) : [];
}

export function designCommentInputText(draft: DesignCommentInput): string {
    return typeof draft === 'string' ? draft : draft.text;
}
export type DesignCommentReaction = NonNullable<DiscussionOpenedMessageV1['reactions']>[number] & Readonly<{ mine?: boolean }>;
export type DesignLinkReviewMark =
    | (Readonly<{ kind: 'photo'; title: string }> & ArtifactReviewAnchorV1)
    | (Readonly<{ kind: 'point' }> & ArtifactReviewAnchorV1)
    | Readonly<{ kind: 'earlier' }>;
export type DesignCommentMessage = Readonly<{
    id: string; author: DesignCommentAuthor; text: string; parts?: readonly DesignCommentPart[]; at: string;
    reactions?: readonly DesignCommentReaction[];
    /** The review’s resolved marks and anonymous earlier-version entries. */
    marks?: readonly DesignLinkReviewMark[];
    /** A preview-link comment the owner moderates: whether guests no longer see it. */
    hidden?: boolean;
    /** The owner-only email a guest left with a preview-link comment. */
    email?: string;
}>;
/** One thread on one layer of one frame, opened from its Discussion. `parent` is the reply target the Actions take. */
export type DesignCommentThread = Readonly<{
    id: string;
    frameId: string;
    nodeId: string;
    where: string;
    resolved: boolean;
    canResolve?: boolean;
    canRestore?: boolean;
    encryptionMode?: 'plain' | 'e2ee';
    messages: readonly DesignCommentMessage[];
    /** Messages the list counts; the rows themselves are read when the thread opens. */
    messageCount?: number;
    /** When its first comment was written; the list reads newest first. */
    startedAt?: number;
    parent: unknown;
    /** A pinned Workflow review can seed Refine from this committed note. */
    reviewNote?: string;
    /** Guest review on the Work's preview link rather than a Work Discussion. */
    source?: 'link';
    /** The root reply target followed by the other guests in this thread. */
    linkReplyRecipients?: readonly Readonly<{ messageId: string; name: string }>[];
    /** Guests of this preview link, keyed by their link-scoped reaction identity. */
    people?: DesignReactionPeople;
    /** Home Discussion admitted by the owner review read. */
    reactionDiscussionId?: string;
    /** A link to the saved picture from Details, with no pin on the current canvas. */
    built?: Readonly<{ number: number; viewId: string }>;
    /** No pin on the current canvas: its layer is gone (`earlier`) or its content could not be read. */
    unpinned?: boolean;
    earlier?: boolean;
}>;
export type DesignCommentModeration = 'hide' | 'show' | 'delete';

export const DesignDiscussionDemand = createContext<Readonly<{
    openThread(threadId: string): (() => void) | undefined;
    state?: 'active' | 'archived';
    loading?: boolean;
    error?: string;
    /** Some comments in this list can't be read here yet. */
    locked?: boolean;
    retry?: () => void;
    selectState?: (state: 'active' | 'archived') => void;
    reopenThread?: (threadId: string) => Promise<void>;
    viewerAccountId?: string | null;
    changeReaction?: (threadId: string, messageId: string, change: DesignReactionChange) => Promise<void>;
    /** The admitted people in one Work Discussion by Account id, for who reacted. */
    readPeople?: (threadId: string) => Promise<DesignReactionPeople>;
    loadMore?: () => void;
    /** Every open comment has been read, guests' included, so their number can be named. */
    counted?: boolean;
    /** The same for the resolved ones. */
    resolvedCounted?: boolean;
    /** Read how many comments are resolved; called when the comment list is shown. */
    countResolved?: () => void;
    /** Read the guest comments on the Work's preview link; called when the comment list is shown. */
    openLinkReview?: () => void;
    /** Read-only review history from rotated/revoked preview links (`public-review-discussions`). */
    previousLinkReviews?: Readonly<{
        entries: readonly DesignLinkReviewHistoryEntry[];
        expressionHost?: DesignCommentExpressionHost;
        hasMore: boolean;
        loading: boolean;
        error?: string | null;
        loadMore?: () => void;
    }>;
}> | null>(null);

function DesignCommentRow(props: { thread: DesignCommentThread; index: number | null; open: boolean; onOpen: (threadId: string) => void }) {
    const { thread } = props;
    const first = thread.messages[0];
    if (!first) return null;
    const replies = Math.max(thread.messageCount ?? 0, thread.messages.length) - 1;
    return (
        <button type="button" role={thread.built ? 'link' : 'listitem'} className={`dce-cm${first.hidden ? ' hid' : ''}${props.open ? ' on' : ''}`} aria-current={props.open || undefined} onClick={() => props.onOpen(thread.id)}>
            {props.index === null ? <span className="n dot" /> : <span className="n">{props.index}</span>}
            <span className="x">
                <span className="h"><span className="dce-av sm" style={{ background: first.author.color }}><DesignFace avatarUrl={first.author.avatarUrl} initials={first.author.initials} /></span><b>{first.author.name}</b>
                    {first.author.relation ? <span className="rel">{first.author.relation}</span> : null}<span className="tm">{first.at}</span></span>
                <span className="p">{first.text}</span>
                <span className="f">{thread.where}{replies > 0 ? <>{thread.where ? <i>·</i> : null}{sayCount(replies, ['plugins.design.ui.1Reply', '1 reply'], ['plugins.design.ui.replies', '{count} replies'])}</> : null}</span>
            </span>
        </button>
    );
}

export function DesignCommentsList(props: {
    threads: readonly DesignCommentThread[];
    /** The thread shown over the canvas. */
    openId?: string | null;
    onOpen: (threadId: string) => void;
    /** On a phone there is no key to press and nothing to click. */
    touch?: boolean;
}) {
    const demand = useContext(DesignDiscussionDemand);
    const openLinkReview = demand?.openLinkReview;
    useEffect(() => { openLinkReview?.(); }, [openLinkReview]);
    const countResolved = demand?.countResolved;
    useEffect(() => { countResolved?.(); }, [countResolved]);
    const resolved = demand?.state === 'archived';
    const shown = props.threads.filter(thread => thread.resolved === resolved);
    const open = shown.filter(thread => !thread.earlier);
    const earlier = shown.filter(thread => thread.earlier);
    const row = (thread: DesignCommentThread, index: number | null) => (
        <Fragment key={thread.id}>
            <DesignCommentRow thread={thread} index={index} open={thread.id === props.openId} onOpen={props.onOpen} />
            {thread.resolved && thread.canRestore && demand?.reopenThread ? <button type="button" className="dce-btn ghost sm" aria-label={say('plugins.design.ui.reopenDiscussion', 'Reopen discussion')}
                onClick={() => void demand.reopenThread?.(thread.id)}>{say('plugins.design.ui.reopen', 'Reopen')}</button> : null}
        </Fragment>
    );
    const count = (ofResolved: boolean) => {
        if (!(ofResolved ? demand?.resolvedCounted : demand?.counted)) return null;
        const total = props.threads.filter(thread => thread.resolved === ofResolved).length;
        return total ? <em> {total}</em> : null;
    };
    const noComments = openLinkReview || props.touch ? say('plugins.design.ui.noCommentsYet', 'No comments yet.')
        : say('plugins.design.ui.noCommentsYetPressC', 'No comments yet. Press C and click a layer to leave one.');
    const previousReviews = demand?.previousLinkReviews;
    const hasPreviousReviews = Boolean(previousReviews && (previousReviews.entries.length > 0 || previousReviews.hasMore || previousReviews.loading || previousReviews.error));
    if (!demand?.selectState && !open.length && !earlier.length && !demand?.loadMore && !hasPreviousReviews) return <div className="dce-empty">{noComments}</div>;
    let pinned = 0;
    return (
        <div className="dce-cms" role="list">
            {demand?.selectState ? <div className="dce-seg" role="group" aria-label={say('plugins.design.ui.discussionState', 'Discussion state')}>
                <button type="button" className={resolved ? '' : 'on'} aria-pressed={!resolved} onClick={() => demand.selectState?.('active')}>{say('plugins.design.ui.openDiscussions', 'Open')}{count(false)}</button>
                <button type="button" className={resolved ? 'on' : ''} aria-pressed={resolved} onClick={() => demand.selectState?.('archived')}>{say('plugins.design.ui.resolved', 'Resolved')}{count(true)}</button>
            </div> : null}
            {demand?.loading ? <div role="status" className="dce-empty">{say('plugins.design.ui.loadingDiscussions', 'Loading discussions…')}</div> : demand?.error ? <div role="alert" className="dce-empty">{demand.error}<button type="button" className="dce-btn ghost" aria-label={say('plugins.design.ui.retryDiscussions', 'Retry discussions')} onClick={demand.retry}>{say('plugins.design.ui.retry', 'Retry')}</button></div> : null}
            {!demand?.loading && !demand?.error && !demand?.locked && !open.length && !earlier.length && !demand?.loadMore && !hasPreviousReviews
                ? <div className="dce-empty">{resolved ? say('plugins.design.ui.noResolvedDiscussions', 'No resolved discussions.') : noComments}</div> : null}
            {open.map((thread) => row(thread, thread.unpinned || resolved ? null : ++pinned))}
            {demand?.locked && !demand.loading ? <div className="dce-empty">{say('plugins.design.ui.someEarlierCommentsCantBe', 'Some earlier comments can’t be read here.')}</div> : null}
            {demand?.loadMore ? <button type="button" className="dce-btn ghost" onClick={demand.loadMore}>{say('plugins.design.ui.loadMoreComments', 'Load more comments')}</button> : null}
            {earlier.length ? <div className="dce-cmh" role="presentation">{say('plugins.design.ui.onAnEarlierVersion', 'On an earlier version')}</div> : null}
            {earlier.map((thread) => row(thread, null))}
            {previousReviews ? (
                <DesignPreviousLinkReviews
                    entries={previousReviews.entries}
                    hasMore={previousReviews.hasMore}
                    loading={previousReviews.loading}
                    error={previousReviews.error}
                    onLoadMore={previousReviews.loadMore}
                    renderExpression={(part, index) => <DesignCommentPartView key={index} part={part} expressionHost={previousReviews.expressionHost} posted />}
                />
            ) : null}
        </div>
    );
}

function DesignCommentPartView({
    part,
    expressionHost,
    posted,
}: {
    part: DesignCommentPart;
    expressionHost?: DesignCommentExpressionHost;
    posted?: boolean;
}) {
    const expression = part.expression;
    const includePackAction = posted === true && part.expressionItemType !== 'emoji';
    const [resolvedPack, setResolvedPack] = useState<Readonly<{
        expression: DesignCommentExpression;
        expressionHost: DesignCommentExpressionHost;
        value: ResolvedCommentPackAsset;
    }> | null>(null);
    useEffect(() => {
        let cancelled = false;
        if (expression?.kind === 'pack_asset' && expressionHost?.resolvePackAsset) {
            void expressionHost.resolvePackAsset(expression, includePackAction).then(
                (value) => { if (!cancelled) setResolvedPack(value ? { expression, expressionHost, value } : null); },
                () => { if (!cancelled) setResolvedPack(null); },
            );
        }
        return () => { cancelled = true; };
    }, [expression, expressionHost, includePackAction]);

    if (expression?.kind === 'pack_asset') {
        // A refreshed comment brings a new object for the same sticker; its picture stays while it is read again.
        const held = resolvedPack?.expression;
        const pack = resolvedPack && held?.kind === 'pack_asset' && held.packId === expression.packId && held.assetId === expression.assetId
            && held.version === expression.version && resolvedPack.expressionHost === expressionHost ? resolvedPack.value : null;
        const content = pack?.dataUrl
            ? <img className={part.expressionItemType === 'emoji' ? 'dce-expr-img emoji' : 'dce-expr-img'} src={pack.dataUrl} alt={part.text} title={part.text} />
            : <span>{part.text}</span>;
        const openPack = includePackAction ? pack?.openPack : undefined;
        return openPack ? (
            <button type="button" aria-label={part.text} aria-haspopup="dialog"
                onClick={event => openPack(event.currentTarget)}>{content}</button>
        ) : content;
    }
    if (expression?.kind === 'linked_gif') {
        return <DesignPostedGif expression={expression} expressionHost={expressionHost} />;
    }
    return <span>{part.text}</span>;
}

const staticGifAvailability = () => undefined;

function DesignPostedGif({ expression: { providerId, vendorId, label, attribution }, expressionHost }: {
    expression: Extract<DesignCommentExpression, { kind: 'linked_gif' }>;
    expressionHost?: DesignCommentExpressionHost;
}) {
    const snapshot = expressionHost?.postedGifAvailability?.current ?? staticGifAvailability;
    const availability = useSyncExternalStore(
        expressionHost?.postedGifAvailability?.subscribe ?? subscribeToStaticSnapshot, snapshot, snapshot,
    );
    const resolve = useCallback((consent: boolean, signal: AbortSignal): Promise<PostedGifResolution> =>
        expressionHost?.resolveLinkedGif?.({ kind: 'linked_gif', providerId, vendorId, label, attribution }, { consent, signal })
            ?? Promise.resolve({ kind: 'unavailable', label }),
    [attribution, expressionHost, label, providerId, vendorId]);
    const { state, grantConsent, onImageError } = usePostedGif({
        providerId, vendorId, label,
        consentScope: expressionHost, availability, resolve,
    });

    if (state.kind === 'linked') {
        return (
            <span className="dce-expr-gif-wrap">
                <img className="dce-expr-gif" src={state.url} alt={state.label} onError={onImageError} />
                <span className="dce-expr-attr">{state.attribution}</span>
            </span>
        );
    }
    if (state.kind === 'consent_required') {
        return (
            <span className="dce-expr-gif-consent">
                <span>{state.label}</span>
                {' '}
                <button type="button" className="dce-b" data-action="load-gif" onClick={grantConsent}>{say('plugins.design.ui.loadGif', 'Load GIF')}</button>
            </span>
        );
    }
    return <span>{state.label}{state.kind === 'unavailable' ? say('plugins.design.ui.gifUnavailable', ' · GIF unavailable') : ''}</span>;
}

export type DesignReactionPerson = Omit<DesignCommentAuthor, 'agent'> & Readonly<{ guest?: true }>;
export type DesignReactionPeople = ReadonlyMap<string, DesignReactionPerson>;
const NO_PEOPLE: DesignReactionPeople = new Map();

/** Who a reaction is from: you first, then the people we can name, then how many others. */
function designReactors(actorIds: readonly string[], viewerAccountId: string | null, people: DesignReactionPeople) {
    const named = actorIds.flatMap(id => {
        const person = people.get(id);
        return id !== viewerAccountId && person ? [{ id, person, name: person.name }] : [];
    });
    const mine = viewerAccountId !== null && actorIds.includes(viewerAccountId);
    const you = mine ? say('plugins.design.ui.you', 'You') : null;
    const others = actorIds.length - named.length - Number(mine);
    const rest = others === 0 ? null : mine || named.length
        ? sayCount(others, ['plugins.design.ui.1Other', '1 other'], ['plugins.design.ui.others', '{count} others'])
        : sayCount(others, ['plugins.design.ui.1Person', '1 person'], ['plugins.design.ui.people', '{count} people']);
    const guestLabel = say('plugins.design.ui.guestUnverified', 'Guest (unverified)');
    const reactorNames = named.map(({ name, person }) => {
        if (!name) return guestLabel;
        return person.guest ? `${name} ${guestLabel}` : name;
    });
    const names = [...(you ? [you] : []), ...reactorNames, ...(rest ? [rest] : [])];
    const label = names.length > 1 ? say('plugins.design.ui.and', '{list} and {last}', { list: names.slice(0, -1).join(', '), last: names.at(-1)! }) : names[0] ?? '';
    return { named, you, rest, label };
}

const DEFAULT_DESIGN_QUICK_REACTIONS = DISCUSSION_QUICK_REACTIONS.map(emoji => ({ kind: 'unicode', emoji } as const));

function DesignQuickReactionChoices({ expressionHost, ownKeys, onPick }: {
    expressionHost?: DesignCommentExpressionHost;
    ownKeys: ReadonlySet<string>;
    onPick(reaction: DesignCommentReaction['reaction']): void;
}) {
    const readQuickReactions = expressionHost?.readQuickReactions;
    const [choices, setChoices] = useState<readonly DesignCommentReaction['reaction'][]>(DEFAULT_DESIGN_QUICK_REACTIONS);
    useEffect(() => {
        if (!readQuickReactions) return;
        const request = new AbortController();
        void readQuickReactions(request.signal).then(result => {
            if (result && !request.signal.aborted) setChoices(result);
        }).catch(() => undefined);
        return () => request.abort();
    }, [readQuickReactions]);
    return choices.map(reaction => {
        const key = messageReactionKey(reaction);
        const label = reaction.kind === 'unicode' ? reaction.emoji : formatExpressionFallbackV1(reaction);
        return <button key={key} type="button" aria-label={label} aria-pressed={ownKeys.has(key)}
            onClick={() => {
                void expressionHost?.recordQuickReaction?.(reaction).catch(() => undefined);
                onPick(reaction);
            }}>{reaction.kind === 'unicode' ? label
                : <DesignCommentPartView part={{ text: label, expression: reaction, expressionItemType: 'emoji' }} expressionHost={expressionHost} />}</button>;
    });
}

function DesignCommentReactions({ reactions, viewerAccountId, people, expressionHost, changeReaction, pickReaction }: {
    reactions: readonly DesignCommentReaction[];
    viewerAccountId: string | null;
    people: DesignReactionPeople;
    expressionHost?: DesignCommentExpressionHost;
    changeReaction?: (change: DesignReactionChange) => Promise<void>;
    pickReaction?: () => Promise<DesignCommentExpressionPick | undefined>;
}) {
    const pills = summarizeMessageReactions(reactions, viewerAccountId, null);
    const roster = pills.map(pill => ({ ...pill, people: designReactors(pill.actorIds, viewerAccountId, people) }));
    const [pending, setPending] = useState(false);
    const reactionsList = useRef<HTMLDivElement>(null);
    const run = async (operation: () => Promise<void>) => {
        setPending(true);
        try { await operation(); }
        finally { setPending(false); }
    };
    if (!pills.length && !changeReaction) return null;
    const toggle = (reaction: (typeof pills)[number]['reaction']) =>
        changeReaction!(resolveMessageReactionToggle(pills, reaction).change);
    const whoReacted = pills.length ? <ul className="who-reacted" aria-label={say('plugins.design.ui.whoReacted', 'Who reacted')}>{roster.map(({ key, reaction, people: { named, you, rest } }) => <li key={key}>
        <span>{reaction.kind === 'unicode' ? reaction.emoji
            : <DesignCommentPartView part={{ text: formatExpressionFallbackV1(reaction), expression: reaction }} expressionHost={expressionHost} />}</span>
        <ul className="people">
            {you ? <li>{you}</li> : null}
            {named.map(({ id, person, name }) => <li key={id}>
                <span className={person.guest ? 'dce-av sm more' : 'dce-av sm'} style={person.guest ? undefined : { background: person.color }} aria-hidden="true">
                    <DesignFace avatarUrl={person.guest ? undefined : person.avatarUrl} initials={person.initials} />
                </span>
                {name ? <span>{name}</span> : null}
                {person.guest ? <span className="rel">{say('plugins.design.ui.guestUnverified', 'Guest (unverified)')}</span> : null}
            </li>)}
            {rest ? <li>{rest}</li> : null}
        </ul>
    </li>)}</ul> : null;
    return (
        <div ref={reactionsList} tabIndex={changeReaction ? -1 : undefined} className="reactions" role="list" aria-label={say('plugins.design.ui.reactions', 'Reactions')}>
            {roster.map(({ key, reaction, count, mine, people: { label: who } }) => {
                const label = reaction.kind === 'unicode' ? reaction.emoji : formatExpressionFallbackV1(reaction);
                const summary = `${label}, ${sayCount(count, ['plugins.design.ui.1Reaction', '1 reaction'], ['plugins.design.ui.reactions2', '{count} reactions'])}${mine ? say('plugins.design.ui.includingYours', ', including yours') : ''}`;
                const expression = reaction.kind === 'unicode' ? label
                    : <DesignCommentPartView part={{ text: label, expression: reaction }} expressionHost={expressionHost} />;
                if (changeReaction) {
                    return <div key={key} role="listitem" aria-label={summary}><button type="button" className={mine ? 'mine' : undefined}
                        aria-pressed={mine} aria-label={mine ? say('plugins.design.ui.removeReaction', 'Remove reaction {reaction}, {count}', { reaction: label, count }) : say('plugins.design.ui.addReaction', 'Add reaction {reaction}, {count}', { reaction: label, count })} title={who}
                        aria-description={who} aria-disabled={pending} onClick={event => {
                            if (pending) return;
                            if (mine && count === 1 && event.currentTarget.matches(':focus')) reactionsList.current?.focus();
                            void run(() => toggle(reaction));
                        }}>{expression}{count > 1 ? ` ${count}` : ''}</button></div>;
                }
                return (
                    <span key={key} role="listitem" className={mine ? 'mine' : undefined} aria-label={summary} title={who}>
                        {expression}{count > 1 ? ` ${count}` : ''}
                    </span>
                );
            })}
            {changeReaction ? <div role="listitem">
                {/* ☺+ as in Session and Discussion rows (Plan E): a quiet glyph after the pills. It opens the six quick
                    reactions, the full picker behind +, and who reacted so far (a phone has no tooltip to say it). */}
                <DesignMenu label={say('plugins.design.ui.addReaction2', 'Add reaction')} role="dialog" triggerClassName="react" menuClassName="dce-react" disabled={pending}
                    trigger={<DesignIcon name="react" size={14} />}>
                    {(close) => <>
                        <div className="quick" role="group" aria-label={say('plugins.design.ui.quickReactions', 'Quick reactions')}>
                            <DesignQuickReactionChoices expressionHost={expressionHost}
                                ownKeys={new Set(pills.filter(pill => pill.mine).map(pill => pill.key))}
                                onPick={reaction => { close(); void run(() => toggle(reaction)); }} />
                            {pickReaction ? <button type="button" className="more" aria-label={say('plugins.design.ui.moreReactions', 'More reactions')} aria-haspopup="dialog" onClick={() => {
                                close();
                                void run(async () => {
                                    const picked = await pickReaction();
                                    if (picked?.kind === 'unicode' || picked?.kind === 'pack_asset') await toggle(picked);
                                });
                            }}><DesignIcon name="plus" size={14} /></button> : null}
                        </div>
                        {whoReacted}
                    </>}
                </DesignMenu>
            </div> : <div role="listitem">
                {/* Somebody who only reads has no reaction menu to find the names in. */}
                <DesignMenu label={say('plugins.design.ui.whoReacted', 'Who reacted')} role="dialog" triggerClassName="react" menuClassName="dce-react"
                    trigger={<DesignIcon name="chevD" size={14} />}>
                    {() => whoReacted}
                </DesignMenu>
            </div>}
        </div>
    );
}

/** Acknowledgment from the submitting host: a posted comment's thread, or what the Session handoff did. */
export type DesignTellDrawing = Readonly<{ kind: 'loading' }>
    | Readonly<{ kind: 'failed'; message: string; onRemove(): void }>
    | Readonly<{ kind: 'ready'; pngBase64: string; note: string; waitingForApproval: boolean; saveFailed?: boolean; approvalOutcome?: DesignHandoff; onRemove(): void }>;

export type DesignCommentSubmissionResult = Readonly<{
    accepted: boolean; threadId?: string; handoff?: DesignHandoff; outcomeUnknown?: boolean; tellSession?: ActionSessionAddressV1;
}>;

type DesignFeedbackTarget = 'agent' | 'comment';
type CommentTarget = CanvasDiscussionNoteV1['target'];
type StandalonePost = Readonly<{
    expression: DesignDraftExpression;
    localId: string;
    commentTarget?: CommentTarget;
    linkReplyTo?: string;
    itemEncryptionMode?: 'plain' | 'e2ee';
}>;
type TellApproval = Readonly<{
    receipt: NonNullable<DesignHandoff['approvalPending']>;
    note: string;
    session?: ActionSessionAddressV1;
}>;
type FeedbackDraft = DesignCommentDraft & Readonly<{
    audience?: DesignFeedbackTarget;
    localId?: string;
    commentTarget?: CommentTarget;
    submittedLinkReplyTo?: string;
    standalonePost?: StandalonePost;
    outcomeUnknown?: true;
    tellApproval?: TellApproval;
}>;

function isUnconfirmedFirstSticker(draft: FeedbackDraft): boolean {
    return draft.outcomeUnknown === true && draft.text === ''
        && draft.expressions?.length === 1 && draft.expressions[0]?.expressionItemType === 'sticker';
}

function readFeedbackDraft(stored: Record<string, unknown> | undefined, linkThread: boolean): FeedbackDraft {
    const text = typeof stored?.text === 'string' ? stored.text : '';
    const expressions = readStoredDraftExpressions(stored?.expressions);
    const linkReplyTo = linkThread && typeof stored?.linkReplyTo === 'string' ? stored.linkReplyTo : undefined;
    const approval = stored?.tellApproval;
    const session = isRecord(approval) ? ActionSessionAddressV1Schema.safeParse(approval.session) : undefined;
    const tellApproval = isRecord(approval) && isPluginActionApprovalRequestCreated(approval.receipt) && typeof approval.note === 'string'
        ? { receipt: approval.receipt, note: approval.note, ...(session?.success ? { session: session.data } : {}) } : undefined;
    let audience: DesignFeedbackTarget | undefined;
    if (text || expressions.length) {
        if (stored?.audience === 'comment' || stored?.audience === 'agent') audience = stored.audience;
        // Only older link replies have a defined recipient independent of the entry point.
        else if (stored?.audience == null) audience = linkThread ? 'comment' : undefined;
        else audience = 'agent';
    }
    const localId = audience && typeof stored?.localId === 'string' ? stored.localId : undefined;
    const commentTarget = localId && !linkThread
        ? CanvasDiscussionNoteV1Schema.shape.target.safeParse(stored?.commentTarget).data : undefined;
    const storedRecipient = stored?.submittedLinkReplyTo;
    // Older drafts kept only the current choice; a saved null represents the first guest.
    const submittedLinkReplyTo = linkThread && localId && storedRecipient !== null
        ? (typeof storedRecipient === 'string' ? storedRecipient : linkReplyTo) : undefined;
    const post = stored?.standalonePost;
    const expression = isRecord(post) ? readStoredDraftExpressions(post.parts)[0] : undefined;
    const standalonePost: StandalonePost | undefined = expression && isRecord(post) && typeof post.localId === 'string' ? {
        expression, localId: post.localId,
        commentTarget: CanvasDiscussionNoteV1Schema.shape.target.safeParse(post.commentTarget).data,
        linkReplyTo: linkThread && typeof post.linkReplyTo === 'string' ? post.linkReplyTo : undefined,
        itemEncryptionMode: post.itemEncryptionMode === 'plain' || post.itemEncryptionMode === 'e2ee' ? post.itemEncryptionMode : undefined,
    } : undefined;
    return { text, expressions, linkReplyTo, audience, localId, commentTarget, submittedLinkReplyTo, standalonePost,
        outcomeUnknown: localId && stored?.outcomeUnknown === true ? true : undefined, tellApproval };
}
/** Who reads it, always true and read from nowhere: no share list, no counts. */
function designFeedbackAudience(target: DesignFeedbackTarget, inSession: boolean, thread: DesignCommentThread | null, agent?: string) {
    if (target === 'comment') return thread?.source === 'link' ? say('plugins.design.ui.everyoneWithThePreviewLink', 'This guest can read it. Everyone else with the link can too, if the link shows everyone’s comments.')
        : say('plugins.design.ui.everyoneWhoCanOpenThis', 'Everyone who can open this design can read it. Agents following the discussion can see it.');
    if (thread) return say('plugins.design.ui.opensASideChatAbout', 'Opens a Side Chat about this thread. It doesn’t ask for a new design.');
    if (inSession && agent) return say('plugins.design.ui.goesToAgentInThisSession', 'Goes to {agent} in this session and to everyone the session is shared with. It doesn’t ask for a new design.', { agent });
    return inSession ? say('plugins.design.ui.goesToThisSessionAnd', 'Goes to this session and everyone it’s shared with. It doesn’t ask for a new design.') : say('plugins.design.ui.opensADraftInA', 'Opens a draft in a new Session. It doesn’t ask for a new design.');
}
/** The name of the Agent this Session runs, for the words under "Tell the agent". */
export type ReadDesignTellAgentName = (signal: AbortSignal) => Promise<string | undefined>;
export function designTellAgentNameReader(hostApi: Partial<Pick<PluginUiHostApi, 'readSession'>> | undefined, sessionId: string | null | undefined): ReadDesignTellAgentName | undefined {
    if (!sessionId || !hostApi?.readSession) return undefined;
    return async signal => (await hostApi.readSession!(sessionId, { includeActivity: false, signal }))?.agent?.displayName;
}
type DesignTellStatus = Readonly<{ tone: 'busy' | 'done' | 'waiting' | 'failed'; text: string; approvalPending?: true; note?: string }>;
function designTellStatus(result: DesignCommentSubmissionResult | undefined, inSession: boolean, inThread: boolean): DesignTellStatus | null {
    const handoff = result?.handoff;
    if (handoff?.approvalPending) return { tone: 'waiting', text: handoff.outcome, approvalPending: true };
    if (!result?.accepted) return handoff?.delivered ? { tone: 'waiting', text: handoff.outcome }
        : { tone: 'failed', text: `${handoff?.outcome ?? say('plugins.design.ui.couldntSendIt', 'Couldn’t send it.')} ${say('plugins.design.ui.yourNoteIsKept', 'Your note is kept.')}` };
    // Only the Session's own answer says "delivered"; a host that opened something else has already shown it.
    if (!handoff) return inThread ? { tone: 'done', text: say('plugins.design.ui.openedInSideChat', 'Opened in Side Chat') } : null;
    if (handoff.newDraftOpened) return { tone: 'done', text: say('plugins.design.ui.openedAsADraftIn', 'Opened as a draft in a new Session') };
    return handoff.sendResult && 'status' in handoff.sendResult && (handoff.sendResult.status === 'held' || handoff.sendResult.status === 'failed')
        ? { tone: 'waiting', text: handoff.outcome } : { tone: 'done', text: inSession ? say('plugins.design.ui.deliveredToThisSession', 'Delivered to this session') : handoff.outcome };
}

/** One line until the words need more; the height limit is the stylesheet's. */
function useGrowingField(ref: React.RefObject<HTMLTextAreaElement | null>, value: string) {
    useLayoutEffect(() => {
        const field = ref.current;
        if (!field) return;
        field.style.height = 'auto';
        field.style.height = `${field.scrollHeight}px`;
    }, [ref, value]);
}

/** A thread anchored to its pin (or, on a phone, the bottom sheet's body), or the composer of a new one on a layer. */
export function DesignCommentPopover(props: {
    thread: DesignCommentThread | null;
    where: string;
    placement: 'anchored' | 'sheet';
    recipient?: Readonly<{ value: DesignFeedbackTarget; onChange(next: DesignFeedbackTarget): void }>;
    style: React.CSSProperties;
    /** The agent can be told from here, and where that goes: this Session, or a draft in a new one. */
    tell?: Readonly<{ inSession: boolean; readAgentName?: ReadDesignTellAgentName | undefined }>;
    tellDrawing?: DesignTellDrawing;
    /** Only people with a shared discussion can comment; without one the note can only go to the agent. */
    canComment: boolean;
    expressionHost?: DesignCommentExpressionHost;
    draftDevice?: DesignFeedbackDraftDevice;
    observeTellApproval?: (receipt: TellApproval['receipt'], signal: AbortSignal, sendSession?: ActionSessionAddressV1) => Promise<DesignMarkupApprovalObservation>;
    focusedMessageId?: string;
    onThreadCreated?: (threadId: string) => void;
    onCommentSettled?: () => void;
    itemEncryptionMode?: 'plain' | 'e2ee';
    accountEncryptionMode?: 'plain' | 'e2ee';
    readCommentTarget?: () => CommentTarget | undefined;
    onReply: (draft: DesignCommentInput, itemEncryptionMode: 'plain' | 'e2ee' | undefined, linkReplyTo: string | undefined, localId: string, commentTarget?: CommentTarget) => Promise<DesignCommentSubmissionResult | undefined>;
    onAskAgent?: (draft: DesignCommentInput) => Promise<DesignCommentSubmissionResult | undefined>;
    /** Resolve the thread; offered only for an existing thread when the host can close it. */
    onResolve?: () => void;
    onRefineNote?: () => void;
    /** Hide, show or delete one preview-link comment; offered on link threads the owner moderates. */
    onModerate?: (messageId: string, change: DesignCommentModeration) => void;
    onClose: () => void;
}) {
    const discussionDemand = useContext(DesignDiscussionDemand);
    const openThread = discussionDemand?.openThread;
    const threadId = props.thread?.id;
    const focusedMessage = useRef<HTMLDivElement>(null);
    const hasFocusedMessage = props.thread?.messages.some(message => message.id === props.focusedMessageId);
    useLayoutEffect(() => {
        if (hasFocusedMessage) focusedMessage.current?.scrollIntoView?.({ block: 'nearest' });
    }, [hasFocusedMessage, props.focusedMessageId]);
    useEffect(() => {
        return threadId ? openThread?.(threadId) : undefined;
    }, [threadId, openThread]);
    // The existing participant read supplies profiles for the active thread when somebody else reacts.
    const readPeople = props.thread && props.thread.source !== 'link' ? discussionDemand?.readPeople : undefined;
    const [loadedPeople, setLoadedPeople] = useState<Readonly<{ threadId: string; people: DesignReactionPeople }>>();
    const people = props.thread?.people ?? (loadedPeople?.threadId === threadId ? loadedPeople?.people : undefined) ?? NO_PEOPLE;
    const otherReactors = [...new Set((props.thread?.messages ?? []).flatMap(message => (message.reactions ?? []).map(reaction => reaction.actorId)))]
        .filter(id => id !== discussionDemand?.viewerAccountId).sort().join();
    useEffect(() => {
        if (!threadId || !readPeople || !otherReactors) return;
        let open = true;
        void readPeople(threadId).then(next => { if (open) setLoadedPeople({ threadId, people: next }); }, () => {});
        return () => { open = false; };
    }, [threadId, readPeople, otherReactors]);
    const [localTarget, setLocalTarget] = useState<DesignFeedbackTarget>(() => props.tell ? 'agent' : 'comment');
    const target = props.recipient?.value ?? localTarget;
    const setTarget = props.recipient?.onChange ?? setLocalTarget;
    const linkThread = props.thread?.source === 'link';
    const [value, setValue] = useState<FeedbackDraft>({ text: '', expressions: [] });
    const latestDraft = useRef(value);
    const [draftSaveFailed, setDraftSaveFailed] = useState(false);
    const [itemEncryptionMode, setItemEncryptionMode] = useState(props.itemEncryptionMode);
    const { request: draftDevice, key: draftKey } = props.draftDevice ?? {};
    const [readAttempt, setReadAttempt] = useState(0);
    const [draftRead, setDraftRead] = useState<Readonly<{
        device: typeof draftDevice; key: string; attempt: number; status: 'ready' | 'failed';
    }>>();
    const readForScope = draftRead?.device === draftDevice && draftRead?.key === draftKey
        && draftRead?.attempt === readAttempt ? draftRead?.status : undefined;
    const draftReadable = !draftDevice || !draftKey || readForScope === 'ready';
    useEffect(() => {
        if (!draftDevice || !draftKey) return;
        let open = true;
        const fail = () => {
            if (open) setDraftRead({ device: draftDevice, key: draftKey, attempt: readAttempt, status: 'failed' });
        };
        void draftDevice({ operation: 'read', scope: 'plugin', key: draftKey }).then(result => {
            if (!open) return;
            if (result.status !== 'ready') {
                fail();
                return;
            }
            const stored = isRecord(result.value) ? result.value : undefined;
            const restored = readFeedbackDraft(stored, linkThread);
            if (restored.audience) setTarget(restored.audience);
            const retainedMode = stored?.itemEncryptionMode;
            if ((restored.text || restored.expressions?.length) && (retainedMode === 'plain' || retainedMode === 'e2ee')) {
                setItemEncryptionMode(retainedMode);
            }
            latestDraft.current = restored;
            setValue(restored);
            setDraftRead({ device: draftDevice, key: draftKey, attempt: readAttempt, status: 'ready' });
        }, fail);
        return () => { open = false; };
    }, [draftDevice, draftKey, linkThread, readAttempt, setTarget]);
    const draft = value.text;
    const pendingExpressions = value.expressions ?? [];
    const emptyDraft = { text: '', expressions: [] };
    const draftRecovery = useRef<{
        note?: Promise<boolean>;
        settlement?: { retry: () => Promise<void>; keepsNote?: boolean };
    }>({});
    const draftParts = (draft: DesignCommentDraft) => [...buildDesignCommentParts({ text: '', expressions: draft.expressions })];
    function showDraft(next: FeedbackDraft) {
        latestDraft.current = next;
        setValue(next);
        if (!next.text && !next.expressions?.length) setItemEncryptionMode(props.itemEncryptionMode);
    }
    function writeDraft(next: FeedbackDraft, key = draftKey) {
        const hasContent = Boolean(next.text || next.expressions?.length);
        if (!draftDevice || !key) return;
        return draftDevice({ operation: 'update', scope: 'plugin', key, initial: emptyDraft,
            set: { text: next.text, expressions: draftParts(next), audience: next.audience ?? null,
                localId: next.localId ?? null, commentTarget: next.commentTarget ?? null, outcomeUnknown: next.outcomeUnknown ?? null,
                ...(!props.thread ? { itemEncryptionMode: hasContent ? itemEncryptionMode ?? null : null } : {}),
                ...(linkThread ? { linkReplyTo: next.linkReplyTo ?? null, submittedLinkReplyTo: next.submittedLinkReplyTo ?? null } : {}),
            },
        });
    }
    function saveDraft(next: FeedbackDraft) {
        const save = async () => {
            const result = await writeDraft(next);
            return !result || result.status === 'ready';
        };
        const attempt = save().catch(() => false);
        draftRecovery.current.note = attempt;
        void attempt.then(saved => {
            if (draftRecovery.current.note !== attempt) return;
            if (saved) draftRecovery.current.note = undefined;
            setDraftSaveFailed(!saved || Boolean(draftRecovery.current.settlement));
        });
        return attempt;
    }
    function writeTellApproval(approval: TellApproval | undefined, clearText = false) {
        if (!draftDevice || !draftKey) return;
        return draftDevice({ operation: 'update', scope: 'plugin', key: draftKey,
            initial: emptyDraft, set: { tellApproval: approval ?? null, ...(clearText ? { text: '' } : {}) } });
    }
    function writeStandalonePost(post: StandalonePost | undefined) {
        if (!draftDevice || !draftKey) return;
        return draftDevice({ operation: 'update', scope: 'plugin', key: draftKey, initial: emptyDraft,
            set: { standalonePost: post ? {
                parts: draftParts({ text: '', expressions: [post.expression] }), localId: post.localId,
                commentTarget: post.commentTarget ?? null, linkReplyTo: post.linkReplyTo ?? null,
                itemEncryptionMode: post.itemEncryptionMode ?? null,
            } : null },
        });
    }
    async function keepStandalonePost(post: StandalonePost, kept: FeedbackDraft | undefined) {
        // The active composer can replay the original submission even when the device cannot keep it yet.
        showDraft({ ...latestDraft.current, standalonePost: kept?.standalonePost ?? post });
        if (!kept) return false;
        if (kept.standalonePost) return true;
        const saved = await writeStandalonePost(post);
        return !saved || saved.status === 'ready';
    }
    async function clearStandalonePost(expectedId = latestDraft.current.standalonePost?.localId) {
        const kept = await readStoredDraft();
        if (kept.standalonePost) {
            if (kept.standalonePost.localId !== expectedId) return true;
            const saved = await writeStandalonePost(undefined);
            if (saved && saved.status !== 'ready') return false;
        }
        if (latestDraft.current.standalonePost?.localId === expectedId) {
            showDraft({ ...latestDraft.current, standalonePost: undefined });
        }
        return true;
    }
    function updateDraft(change: DesignCommentDraft, destination: DesignFeedbackTarget = target) {
        if (!draftReadable) return;
        const previous = latestDraft.current;
        const audience = change.text || change.expressions?.length ? destination : undefined;
        const sameComment = previous.text.trim() === change.text.trim()
            && pluginJsonValuesEqual(previous.expressions ?? [], change.expressions ?? []);
        const next: FeedbackDraft = { ...change, audience,
            localId: sameComment ? previous.localId : undefined,
            commentTarget: sameComment ? previous.commentTarget : undefined,
            submittedLinkReplyTo: sameComment ? previous.submittedLinkReplyTo : undefined,
            standalonePost: previous.standalonePost,
            outcomeUnknown: sameComment ? previous.outcomeUnknown : undefined,
            tellApproval: previous.tellApproval,
        };
        // Edits can supersede a note submission, but a standalone sticker has its own settlement.
        if (!next.standalonePost && !draftRecovery.current.settlement?.keepsNote) {
            draftRecovery.current.settlement = undefined;
        }
        showDraft(next);
        void saveDraft(next);
    }
    async function readStoredDraft() {
        if (!draftDevice || !draftKey) return latestDraft.current;
        const kept = await draftDevice({ operation: 'read', scope: 'plugin', key: draftKey });
        if (kept.status !== 'ready') throw new Error('Cannot read the draft');
        return readFeedbackDraft(isRecord(kept.value) ? kept.value : undefined, linkThread);
    }
    // A dismissed composer can settle after its replacement writes to the same device key.
    async function readSubmittedDraft(submitted: FeedbackDraft, allowUnstoredId = false) {
        if (!draftDevice || !draftKey) return { same: true, draft: submitted };
        const draft = await readStoredDraft();
        return { same: draft.text === submitted.text && draft.linkReplyTo === submitted.linkReplyTo && draft.audience === submitted.audience
            && (draft.localId === submitted.localId || (allowUnstoredId && draft.localId === undefined))
            && pluginJsonValuesEqual(draft.expressions, readStoredDraftExpressions(draftParts(submitted))), draft };
    }
    async function settleDraft(
        operation: () => Promise<boolean>,
        { afterRetry, keepsNote }: { afterRetry?: () => void; keepsNote?: boolean } = {},
    ) {
        const settle = async () => {
            const saved = await operation().catch(() => false);
            draftRecovery.current.settlement = saved ? undefined : {
                keepsNote,
                retry: async () => {
                    if (await settle()) afterRetry?.();
                },
            };
            if (!saved || !draftRecovery.current.note) setDraftSaveFailed(!saved);
            return saved;
        };
        return settle();
    }
    const composer = useRef<HTMLTextAreaElement | null>(null);
    const telling = target === 'agent';
    const linkRecipients = props.thread?.linkReplyRecipients;
    const linkReplyTo = value.standalonePost ? value.standalonePost.linkReplyTo : value.linkReplyTo;
    const linkRecipient = linkReplyTo ? linkRecipients?.find(recipient => recipient.messageId === linkReplyTo) : linkRecipients?.[0];
    const commentMode = props.thread ? props.thread.encryptionMode : itemEncryptionMode;
    const inSession = props.tell?.inSession === true;
    const [agentName, setAgentName] = useState<string>();
    const readAgentName = useRef(props.tell?.readAgentName);
    useLayoutEffect(() => { readAgentName.current = props.tell?.readAgentName; });
    useEffect(() => {
        if (!inSession) return;
        const reading = new AbortController();
        // Without the name the words stay true, so a failed read needs no message.
        readAgentName.current?.(reading.signal).then(name => { if (!reading.signal.aborted) setAgentName(name); }, () => {});
        return () => reading.abort();
    }, [inSession]);
    const canCompose = !props.thread?.resolved && (props.canComment || Boolean(props.tell));
    const audience = useId();
    const [submittedStatus, setStatus] = useState<DesignTellStatus | null>(null);
    const clearStatus = () => setStatus(current => current?.approvalPending ? current : null);
    const { tellApproval } = value;
    const { observeTellApproval } = props;
    useEffect(() => {
        if (!tellApproval || !observeTellApproval) return;
        const observer = new AbortController();
        const reportUnavailable = (outcome?: string) => {
            if (!observer.signal.aborted) setStatus({ tone: 'waiting', text: designMarkupApprovalInbox(outcome),
                approvalPending: true, note: tellApproval.note });
        };
        const settleApproval = async ({ settled, handoff }: DesignMarkupApprovalObservation) => {
            if (observer.signal.aborted) return;
            if (!settled) return reportUnavailable(handoff.outcome);
            await settleDraft(async () => {
                if (observer.signal.aborted) return true;
                const kept = await readStoredDraft();
                if (observer.signal.aborted) return true;
                if (kept.tellApproval && kept.tellApproval.receipt.artifactId !== tellApproval.receipt.artifactId) {
                    showDraft({ ...latestDraft.current, tellApproval: kept.tellApproval });
                    return true;
                }
                const matches = (draft: FeedbackDraft) => draft.audience === 'agent' && draft.text === tellApproval.note;
                const clearText = Boolean(kept.tellApproval && handoff.delivered && matches(kept) && matches(latestDraft.current));
                if (kept.tellApproval) {
                    const saved = await writeTellApproval(undefined, clearText);
                    if (saved && saved.status !== 'ready') return false;
                }
                if (!observer.signal.aborted) {
                    const current = latestDraft.current;
                    showDraft({ ...current, tellApproval: undefined, ...(clearText && matches(current) ? { text: '' } : {}) });
                    const status = designTellStatus({ accepted: handoff.delivered, handoff }, false, Boolean(threadId));
                    setStatus(status && { ...status, note: tellApproval.note });
                }
                return true;
            }, { keepsNote: true });
        };
        void observeTellApproval(tellApproval.receipt, observer.signal, tellApproval.session)
            .then(settleApproval, () => reportUnavailable());
        return () => observer.abort();
    }, [draftDevice, draftKey, observeTellApproval, tellApproval, threadId]);
    useGrowingField(composer, draft);
    const pickerRequest = useRef<AbortController | null>(null);
    useEffect(() => () => pickerRequest.current?.abort(), [threadId]);
    const [pickerFailed, setPickerFailed] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const unconfirmedSticker = isUnconfirmedFirstSticker(value);
    const commentDraftLocked = submitting || !draftReadable || Boolean(value.standalonePost) || unconfirmedSticker;
    // Like the picker, shortcodes belong to a comment: a Session's input has no place for expressions.
    const suggestExpressions = !commentDraftLocked && !telling && !props.thread?.resolved ? props.expressionHost?.suggestExpressions : undefined;
    const composing = useRef(false);
    const nextCaret = useRef<number | null>(null);
    const shortcodes = useDesignCommentShortcodes({
        readSuggestions: suggestExpressions,
        onChoose: (text, caret, { choice, expressionItemType }) => {
            if (latestDraft.current.standalonePost || isUnconfirmedFirstSticker(latestDraft.current)) return;
            nextCaret.current = caret;
            const expressions = latestDraft.current.expressions ?? [];
            if (choice.kind !== 'pack_asset') {
                updateDraft({ ...latestDraft.current, text, expressions });
                return;
            }
            const expression = { ...choice, expressionItemType };
            if (expressionItemType === 'sticker') {
                updateDraft({ ...latestDraft.current, text, expressions });
                void send(expression);
            } else {
                updateDraft({ ...latestDraft.current, text, expressions: [...expressions, expression] });
            }
        },
    });
    useLayoutEffect(() => {
        if (nextCaret.current === null) return;
        const caret = nextCaret.current;
        nextCaret.current = null;
        composer.current?.setSelectionRange(caret, caret);
    }, [draft]);
    // Expressions belong to the discussion; the Session's input has no place for them, so they wait there.
    const drawing = telling ? props.tellDrawing : undefined;
    const waitingForDrawingApproval = drawing?.kind === 'ready' && drawing.waitingForApproval;
    const approvalOutcome = drawing?.kind === 'ready' ? drawing.approvalOutcome : undefined;
    const status: DesignTellStatus | null = approvalOutcome
        ? { tone: approvalOutcome.delivered ? 'done' : 'failed', text: approvalOutcome.outcome }
        : waitingForDrawingApproval
            ? { tone: 'waiting', text: say('plugins.design.ui.waitingForApprovalBeforeIt', 'Waiting for approval before it is sent.') }
            : telling && tellApproval
                ? submittedStatus ?? { tone: 'waiting', text: readDesignHandoff(tellApproval.receipt).outcome }
                : telling ? submittedStatus : null;
    const hasContent = Boolean(draft.trim() || drawing?.kind === 'ready' || (!telling && (pendingExpressions.length > 0 || value.standalonePost)));
    // An open thread can go to the agent as it is, without another word.
    const canSendToTarget = draftReadable && !submitting && (telling
        ? Boolean(props.tell) && !tellApproval && !submittedStatus?.approvalPending && (!drawing || drawing.kind === 'ready' && !waitingForDrawingApproval)
        : props.canComment);
    const canSend = canSendToTarget && (hasContent || (telling && Boolean(threadId)));
    const send = async (standalone?: DesignDraftExpression) => {
        if (standalone ? !canSendToTarget : !canSend) return;
        const replay = telling ? undefined : latestDraft.current.standalonePost;
        if (replay && standalone) return;
        standalone ??= replay?.expression;
        setSubmitting(true);
        if (telling) setStatus({ tone: 'busy', text: threadId ? say('plugins.design.ui.openingASideChat', 'Opening a Side Chat…') : inSession && !drawing ? say('plugins.design.ui.sendingToThisSession', 'Sending to this session…') : say('plugins.design.ui.openingADraft', 'Opening a draft…') });
        let result: DesignCommentSubmissionResult | undefined;
        let submitted = latestDraft.current;
        if (standalone && !replay && !submitted.text && !submitted.expressions?.length) {
            submitted = { ...submitted, expressions: [standalone], audience: 'comment' };
            standalone = undefined;
        }
        // A dismissed root stays in its own composer while its submission is in flight.
        const markRootUnconfirmed = !telling && !standalone && !threadId && !submitted.outcomeUnknown;
        let post: StandalonePost | undefined;
        try {
            const reuseId = !standalone && (!linkThread || submitted.submittedLinkReplyTo === submitted.linkReplyTo);
            const localId = replay?.localId ?? (reuseId ? submitted.localId : undefined) ?? globalThis.crypto.randomUUID();
            const commentTarget = replay ? replay.commentTarget : telling || linkThread ? undefined
                : (!standalone ? submitted.commentTarget : undefined) ?? props.readCommentTarget?.();
            const recipient = replay ? replay.linkReplyTo : submitted.linkReplyTo;
            const mode = replay ? replay.itemEncryptionMode : props.thread ? undefined : itemEncryptionMode;
            if (standalone) post = replay ?? { expression: standalone, localId, commentTarget, linkReplyTo: recipient, itemEncryptionMode: mode };
            if (!telling) {
                if (!standalone) {
                    const outcomeUnknown = markRootUnconfirmed || (reuseId && submitted.outcomeUnknown) ? true : undefined;
                    const alreadyStored = submitted.localId === localId && submitted.commentTarget === commentTarget
                        && submitted.outcomeUnknown === outcomeUnknown;
                    submitted = { ...submitted, audience: 'comment', localId, commentTarget, outcomeUnknown, submittedLinkReplyTo: recipient };
                    latestDraft.current = submitted;
                    if (!alreadyStored || draftSaveFailed || draftRecovery.current.note) await saveDraft(submitted);
                    setValue(submitted);
                }
            }
            const comment = standalone ? { text: '', expressions: [standalone] }
                : submitted.expressions?.length ? { text: submitted.text, expressions: submitted.expressions } : submitted.text;
            result = await (telling ? props.onAskAgent?.(draft)
                : props.onReply(comment, mode, recipient, localId, commentTarget));
        } catch {
            // The host presents submission failures; a rejected callback also keeps the draft.
        }
        try {
            const created = result?.threadId;
            const pending = telling && !drawing ? result?.handoff?.approvalPending : undefined;
            if (pending && observeTellApproval) {
                const session = result?.tellSession;
                const approval: TellApproval = { receipt: pending, note: draft, ...(session ? { session } : {}) };
                await settleDraft(async () => {
                    const saved = await writeTellApproval(approval);
                    return !saved || saved.status === 'ready';
                }, { keepsNote: true });
                showDraft({ ...latestDraft.current, tellApproval: approval });
            } else if (!telling && (result?.accepted || created)) {
                if (!standalone) {
                    draftRecovery.current.note = undefined;
                    showDraft(emptyDraft);
                }
                const threadCreated = () => {
                    if (composer.current && created) props.onThreadCreated?.(created);
                };
                const commentSettled = () => {
                    if (composer.current) props.onCommentSettled?.();
                };
                const settled = await settleDraft(async () => {
                    // Switching slots after a sticker would drop a companion note the device refused.
                    if (standalone && composer.current && await draftRecovery.current.note === false) return false;
                    const companion = standalone && composer.current ? latestDraft.current : submitted;
                    if (replay && !(await clearStandalonePost(replay.localId))) return false;
                    const { same, draft: kept } = await readSubmittedDraft(companion, !standalone);
                    if (!same) return true;
                    if (standalone && !threadId && created && props.onThreadCreated && kept.outcomeUnknown) {
                        showDraft(emptyDraft);
                        return true;
                    }
                    if (standalone && !threadId && created && props.onThreadCreated
                        && draftDevice && props.draftDevice && (companion.text || companion.expressions?.length)) {
                        const destination = props.draftDevice.keyForThread(created);
                        const existing = await draftDevice({ operation: 'read', scope: 'plugin', key: destination });
                        if (existing.status !== 'ready') return false;
                        const reply = readFeedbackDraft(isRecord(existing.value) ? existing.value : undefined, linkThread);
                        if (reply.text || reply.expressions?.length || reply.standalonePost) {
                            showDraft(reply);
                            return true;
                        }
                        const written = await writeDraft(kept, destination);
                        if (written?.status !== 'ready') return false;
                    }
                    if (!standalone || (!threadId && created && props.onThreadCreated)) {
                        const cleared = await writeDraft(emptyDraft);
                        if (cleared && cleared.status !== 'ready') return false;
                    }
                    return true;
                }, {
                    keepsNote: Boolean(standalone),
                    afterRetry: () => {
                        if (standalone) threadCreated();
                        commentSettled();
                    },
                });
                if (!standalone || settled) threadCreated();
                if (settled) commentSettled();
            } else if (!telling && !standalone && result && (result.outcomeUnknown || markRootUnconfirmed)) {
                const outcomeUnknown = result.outcomeUnknown ? true : undefined;
                showDraft({ ...submitted, outcomeUnknown });
                await settleDraft(async () => {
                    const { same, draft: kept } = await readSubmittedDraft(submitted);
                    if (!same || kept.outcomeUnknown === outcomeUnknown || !draftDevice || !draftKey) return true;
                    const saved = await draftDevice({ operation: 'update', scope: 'plugin', key: draftKey,
                        initial: emptyDraft, set: { outcomeUnknown: outcomeUnknown ?? null },
                    });
                    return saved.status === 'ready';
                });
            } else if (post && !replay) {
                const sticker = post;
                await settleDraft(async () => {
                    // A failed device write can leave the newest note or its submission ID only in this composer.
                    if (result?.outcomeUnknown || (composer.current && await draftRecovery.current.note === false)) {
                        return keepStandalonePost(sticker, await readStoredDraft().catch(() => undefined));
                    }
                    const { same, draft: kept } = await readSubmittedDraft(submitted);
                    // A prepared note owns its ID even before the host returns an outcome.
                    if (kept.localId || kept.linkReplyTo !== sticker.linkReplyTo) {
                        return keepStandalonePost(sticker, kept);
                    }
                    const next: FeedbackDraft = {
                        ...kept, expressions: [...(kept.expressions ?? []), sticker.expression],
                        audience: same ? 'comment' : kept.audience, localId: undefined, commentTarget: undefined,
                    };
                    if (same) showDraft(next);
                    const saved = same ? await writeDraft(next) : draftDevice && draftKey
                        ? await draftDevice({ operation: 'update', scope: 'plugin', key: draftKey,
                            initial: emptyDraft, set: { expressions: draftParts(next), localId: null, commentTarget: null },
                        }) : undefined;
                    if (saved && saved.status !== 'ready') return false;
                    if (!same) showDraft(next);
                    return true;
                });
            }
        } finally {
            setSubmitting(false);
            if (telling) setStatus(drawing?.kind === 'ready' && result && (!result.handoff || result.handoff.approvalPending)
                || observeTellApproval && result?.handoff?.approvalPending
                ? null : designTellStatus(result, inSession, Boolean(threadId)));
        }
    };
    const canAttachExpression = Boolean(props.expressionHost?.openExpressionPicker);
    const pickExpression = async (mode?: 'react') => {
        if (pickerRequest.current || !props.expressionHost?.openExpressionPicker) return;
        const request = new AbortController();
        setPickerFailed(false);
        pickerRequest.current = request;
        try {
            const picked = await props.expressionHost.openExpressionPicker(request.signal, mode);
            return request.signal.aborted ? undefined : picked;
        } catch {
            if (!request.signal.aborted) setPickerFailed(true);
        } finally {
            if (pickerRequest.current === request) pickerRequest.current = null;
        }
    };
    const openPicker = async () => {
        if (commentDraftLocked) return;
        shortcodes.dismiss();
        const from = composer.current?.selectionStart ?? draft.length;
        const to = composer.current?.selectionEnd ?? from;
        const picked = await pickExpression();
        if (!picked || latestDraft.current.standalonePost || isUnconfirmedFirstSticker(latestDraft.current)) return;
        const choice = picked.kind === 'compose' ? picked.choice : picked;
        if (choice.kind === 'unicode') {
            const current = latestDraft.current;
            updateDraft({ ...current, text: current.text.slice(0, from) + choice.emoji + current.text.slice(to) });
            composer.current?.focus();
            return;
        }
        const expression: DesignDraftExpression = picked.kind === 'compose' && choice.kind === 'pack_asset'
            ? { ...choice, expressionItemType: picked.delivery === 'send' ? 'sticker' : 'emoji' }
            : choice;
        if (picked.kind === 'compose' && picked.delivery === 'send') {
            void send(expression);
        } else {
            const current = latestDraft.current;
            updateDraft({ ...current, expressions: [...(current.expressions ?? []), expression] });
        }
    };
    const changeReaction = discussionDemand?.changeReaction;
    const reactionDiscussionId = props.thread?.source === 'link' ? props.thread.reactionDiscussionId : threadId;
    const sheet = props.placement === 'sheet';
    const sendLabel = telling && threadId && !hasContent ? say('plugins.design.ui.sendThisThreadToThe', 'Send this thread to the agent') : telling ? say('plugins.design.ui.send', 'Send') : say('plugins.design.ui.postComment', 'Post comment');
    const clear = telling && draft.length > 0 ? <button type="button" className="dce-btn ghost" disabled={submitting || !draftReadable} onClick={() => {
        updateDraft({ ...latestDraft.current, text: '' });
        clearStatus();
        composer.current?.focus();
    }}>{say('plugins.design.ui.clear', 'Clear')}</button> : null;
    const submit = <button type="button" className={sheet ? 'dce-btn primary' : 'send'} aria-label={!sheet || telling ? say('plugins.design.ui.send', 'Send') : undefined}
        title={sheet ? undefined : sendLabel} disabled={!canSend} onClick={() => void send()}>
        {sheet ? (telling ? say('plugins.design.ui.send', 'Send') : say('plugins.design.ui.postComment', 'Post comment')) : <DesignIcon name="arrowUp" size={15} />}
    </button>;
    return (
        <div className={sheet ? 'dce-thread sheet' : 'dce-flt dce-thread'} role={sheet ? undefined : 'dialog'} aria-label={sheet ? undefined : props.thread ? say('plugins.design.ui.commentsOn', 'Comments on {place}', { place: props.where }) : say('plugins.design.ui.feedbackOn2', 'Feedback on {place}', { place: props.where })} style={props.style}>
            {(!sheet || props.onResolve) ? <div className="th">
                {!sheet ? <span className="where"><DesignIcon name="frame" size={12} />{props.where}</span> : null}
                <span className="sp" />
                {props.onResolve ? <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.resolve', 'Resolve')} title={say('plugins.design.ui.resolve', 'Resolve')} onClick={props.onResolve}><DesignIcon name="check" /></button> : null}
                {!sheet ? <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.close', 'Close')} onClick={props.onClose}><DesignIcon name="x" /></button> : null}
            </div> : null}
            {props.thread ? <div className="msgs">
                {props.thread.messages.map((message) => (
                    <div key={message.id} className={`msg${message.hidden ? ' hid' : ''}`}
                        ref={message.id === props.focusedMessageId ? focusedMessage : undefined}
                        data-focused-comment={message.id === props.focusedMessageId ? '' : undefined}>
                        <span className={`dce-av sm${message.author.agent ? ' agent' : ''}`} style={message.author.agent ? undefined : { background: message.author.color }}>
                            {message.author.agent ? <DesignIcon name="sparkle" size={11} /> : <DesignFace avatarUrl={message.author.avatarUrl} initials={message.author.initials} />}
                        </span>
                        <div className="body">
                            <div className="who"><b>{message.author.name}</b>{message.author.relation ? <span className="rel">{message.author.relation}</span> : null}
                                {message.hidden ? <span className="rel">{say('plugins.design.ui.hiddenFromGuests', 'Hidden from guests')}</span> : null}<span className="tm">{message.at}</span>
                                {props.onModerate && message.hidden !== undefined ? <span className="mod">
                                    <button type="button" className="dce-ib" aria-label={message.hidden ? say('plugins.design.ui.showToGuests', 'Show to guests') : say('plugins.design.ui.hideFromGuests', 'Hide from guests')} title={message.hidden ? say('plugins.design.ui.showToGuests', 'Show to guests') : say('plugins.design.ui.hideFromGuests', 'Hide from guests')}
                                        aria-pressed={message.hidden} onClick={() => props.onModerate?.(message.id, message.hidden ? 'show' : 'hide')}><DesignIcon name="eye" size={13} /></button>
                                    <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.deleteComment', 'Delete comment')} title={say('plugins.design.ui.deleteComment', 'Delete comment')} onClick={() => props.onModerate?.(message.id, 'delete')}><DesignIcon name="trash" size={13} /></button>
                                </span> : null}</div>
                            {message.email ? <div className="em">{message.email}</div> : null}
                            <p>{message.parts ? message.parts.map((part, index) => (
                                <DesignCommentPartView key={index} part={part} expressionHost={props.expressionHost} posted />
                            )) : message.text}</p>
                            <DesignCommentReactions reactions={message.reactions ?? []} people={people} expressionHost={props.expressionHost}
                                viewerAccountId={props.thread?.source === 'link'
                                    ? message.reactions?.find(reaction => reaction.mine)?.actorId ?? null
                                    : discussionDemand?.viewerAccountId ?? null}
                                {...(reactionDiscussionId && changeReaction ? {
                                    changeReaction: (change) => changeReaction(reactionDiscussionId, message.id, change),
                                    ...(canAttachExpression ? { pickReaction: () => pickExpression('react') } : {}),
                                } : {})} />
                        </div>
                    </div>
                ))}
            </div> : null}
            {props.onRefineNote ? <div className="aud">
                <button type="button" className="dce-btn ghost" onClick={props.onRefineNote}>{say('plugins.design.ui.refineWithThis', 'Refine with this')}</button>
            </div> : null}
            {canCompose ? <div className="aud">
                {props.tell && props.canComment ? <Segmented name={say('plugins.design.ui.whoItsFor', 'Who it’s for')} value={target} describedBy={audience} disabled={submitting || !draftReadable || unconfirmedSticker}
                    options={[['agent', say('plugins.design.ui.tellTheAgent', 'Tell the agent')], ['comment', say('plugins.design.ui.commentOnDesign', 'Comment on design')]]}
                    onPick={next => {
                        if (next === target) return;
                        setTarget(next);
                        const current = latestDraft.current;
                        if (current.text || current.expressions?.length) updateDraft(current, next);
                        clearStatus();
                    }} /> : null}
                <p id={audience}><DesignIcon name="users" size={13} /><span>{designFeedbackAudience(target, inSession, props.thread, agentName)}</span></p>
            </div> : null}
            {!telling && linkRecipients && (linkRecipients.length > 1 || (linkReplyTo && !linkRecipient)) ? (
                <div className="aud">
                    <DesignMenu label={say('plugins.design.ui.whoItsFor', 'Who it’s for')} triggerLabel={linkRecipient?.name}
                        triggerClassName="dce-btn ghost" disabled={commentDraftLocked} canStayOpen={!commentDraftLocked}
                        trigger={<>{linkRecipient?.name ?? say('plugins.design.ui.whoItsFor', 'Who it’s for')} <DesignIcon name="chevD" size={14} /></>}>
                        {close => linkRecipients.map((recipient, index) => (
                            <button key={recipient.messageId} type="button" className="dce-mi2" role="menuitemradio"
                                aria-checked={recipient === linkRecipient} onClick={() => {
                                    updateDraft({ ...latestDraft.current, linkReplyTo: index === 0 ? undefined : recipient.messageId });
                                    close();
                                }}><span className="t">{recipient.name}</span></button>
                        ))}
                    </DesignMenu>
                </div>
            ) : null}
            {!telling && (value.standalonePost || pendingExpressions.length > 0) ? (
                <div className="dce-expr-tray" role="list" aria-label={say('plugins.design.ui.attachedExpressions', 'Attached expressions')}>
                    {value.standalonePost ? (
                        <button
                            type="button"
                            className="dce-expr-chip"
                            disabled={submitting || !draftReadable}
                            aria-label={say('plugins.design.ui.remove2', 'Remove {name}', { name: value.standalonePost.expression.label })}
                            onClick={() => {
                                setSubmitting(true);
                                void settleDraft(clearStandalonePost).finally(() => setSubmitting(false));
                            }}
                        >
                            {value.standalonePost.expression.label} ×
                        </button>
                    ) : null}
                    {pendingExpressions.map((expr, index) => (
                        <button
                            key={index}
                            type="button"
                            className="dce-expr-chip"
                            disabled={submitting || !draftReadable}
                            onClick={() => updateDraft({ ...value, expressions: pendingExpressions.filter((_, i) => i !== index) })}
                        >
                            {expr.label} ×
                        </button>
                    ))}
                </div>
            ) : null}
            {pickerFailed ? <div role="status">{say('plugins.design.ui.expressionsAreUnavailableTryAgain', 'Expressions are unavailable. Try again.')}</div> : null}
            {shortcodes.rows.length ? <div className="dce-expr-suggestions" id={shortcodes.listId} role="listbox" aria-label={say('plugins.design.ui.expressions', 'Expressions')}>
                {shortcodes.rows.map((row, index) => {
                    const active = shortcodes.activeIndex === index;
                    return <button key={row.key} id={`${shortcodes.listId}-${index}`} type="button" role="option" tabIndex={-1}
                        aria-selected={active} className={`dce-mi2${active ? ' on' : ''}`}
                        onMouseDown={(event) => event.preventDefault()} onClick={() => shortcodes.choose(row, composer.current)}>
                        {row.replacement.text ? <span aria-hidden="true">{row.replacement.text}</span> : null}
                        <span className="t">{row.label}</span>
                    </button>;
                })}
            </div> : null}
            {drawing ? <div className="dce-tell-drawing">
                {drawing.kind === 'loading' ? <span role="status">{say('plugins.design.ui.loading2', 'Loading…')}</span> : <>
                    {drawing.kind === 'ready' ? <>
                        <img src={`data:image/png;base64,${drawing.pngBase64}`} alt={say('plugins.design.ui.drawing2', 'Drawing')} />
                        {drawing.note.trim() ? <span>{drawing.note.trim()}</span> : null}
                    </> : <span role="alert">{drawing.message}</span>}
                    <button type="button" className="dce-ib" disabled={submitting}
                        aria-label={say('plugins.design.ui.remove2', 'Remove {name}', { name: say('plugins.design.ui.drawing2', 'Drawing') })}
                        onClick={() => { drawing.onRemove(); clearStatus(); }}><DesignIcon name="x" size={14} /></button>
                </>}
            </div> : null}
            {canCompose ? <div className="compose">
                <textarea ref={composer} className="dce-prompt" rows={1} value={draft} readOnly={submitting || !draftReadable || unconfirmedSticker} autoFocus={!props.thread}
                    aria-label={telling ? say('plugins.design.ui.feedbackForTheAgent', 'Feedback for the agent') : say('plugins.design.ui.comment', 'Comment')} aria-describedby={audience}
                    placeholder={telling ? say('plugins.design.ui.tellTheAgentWhatYou', 'Tell the agent what you think') : props.thread ? say('plugins.design.ui.replyOrMention', 'Reply or @mention') : say('plugins.design.ui.addAComment', 'Add a comment')}
                    role={suggestExpressions ? 'combobox' : undefined}
                    aria-expanded={suggestExpressions ? shortcodes.rows.length > 0 : undefined}
                    aria-autocomplete={suggestExpressions ? 'list' : undefined}
                    aria-controls={shortcodes.rows.length ? shortcodes.listId : undefined}
                    aria-activedescendant={shortcodes.rows.length ? `${shortcodes.listId}-${shortcodes.activeIndex}` : undefined}
                    onChange={(event) => {
                        updateDraft({ ...value, text: event.target.value });
                        clearStatus();
                        if (!composing.current) shortcodes.update(event.currentTarget);
                    }}
                    onSelect={(event) => { if (!composing.current) shortcodes.update(event.currentTarget); }}
                    onCompositionStart={() => { composing.current = true; shortcodes.dismiss(); }}
                    onCompositionEnd={(event) => { composing.current = false; shortcodes.update(event.currentTarget); }}
                    onBlur={shortcodes.dismiss}
                    onKeyDown={(event) => {
                        if (!composing.current && shortcodes.onKeyDown(event)) return;
                        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (hasContent) void send(); }
                        if (event.key === 'Escape') props.onClose();
                    }} />
                {canAttachExpression && !telling ? (
                    <button type="button" className="dce-ib" disabled={commentDraftLocked} aria-label={say('plugins.design.ui.addExpression', 'Add expression')} title={say('plugins.design.ui.addExpression', 'Add expression')} onClick={openPicker}>
                        <DesignIcon name="sparkle" size={14} />
                    </button>
                ) : null}
                {!sheet ? <>{clear}{submit}</> : null}
            </div> : null}
            {!telling && !props.thread?.resolved && commentMode === 'plain' && props.accountEncryptionMode === 'e2ee'
                ? <p className="tell">{say('plugins.design.ui.plainCommentNotice', "This Design isn't encrypted, so your comment won't be either.")}</p> : null}
            {(draftSaveFailed || readForScope === 'failed') ? <p className="tell failed" role="alert">
                <DesignIcon name="alert" size={13} /><span>{say('plugins.design.ui.notSaved', 'Not saved')}</span>
                <button type="button" className="dce-btn ghost" disabled={submitting}
                    onClick={() => {
                        if (readForScope === 'failed') {
                            setReadAttempt(attempt => attempt + 1);
                            return;
                        }
                        setSubmitting(true);
                        const retry = async () => {
                            if (await draftRecovery.current.note === false) await saveDraft(latestDraft.current);
                            await draftRecovery.current.settlement?.retry();
                        };
                        void retry().finally(() => setSubmitting(false));
                    }}>{say('plugins.design.ui.retry', 'Retry')}</button>
            </p> : null}
            {drawing?.kind === 'ready' && drawing.saveFailed ? <p className="tell failed" role="alert">
                <DesignIcon name="alert" size={13} /><span>{say('plugins.design.ui.couldNotSaveThisDrawing', 'Could not save this drawing on this device.')}</span>
            </p> : null}
            {status ? <p className={`tell ${status.tone}`} role={status.tone === 'failed' ? 'alert' : 'status'}>
                {status.tone === 'busy' ? <i className="dce-spin" /> : <DesignIcon name={status.tone === 'done' ? 'check' : 'alert'} size={13} />}<span>{status.note && status.note !== draft ? <><q>{status.note}</q>{' '}</> : null}{status.text}</span>
            </p> : null}
            {sheet && !props.thread?.resolved ? <div className="dce-feedback-actions">
                {submit}
                {clear}
                <button type="button" className="dce-btn ghost" onClick={props.onClose}>{say('plugins.design.ui.cancel', 'Cancel')}</button>
            </div> : null}
        </div>
    );
}

/* ───────── proposals ───────── */

export type DesignProposalChange = Readonly<{ nodeId: string; label: string; detail: string }>;
export type DesignProposalReviewItem = Readonly<{
    id: string;
    /** The proposal message reference `proposals/decide` takes. */
    ref: DiscussionOpenedMessageV1['messageRef'];
    target: CanvasNodeRefV1;
    producerSessionId?: string;
    /** "Ari's Codex": the agent under the person it acts for. */
    proposer: string;
    createdAt?: number;
    frameTitle: string;
    source: string;
    currentRevision: ArtifactRevisionV1;
    operations: readonly DesignLayerEditV1[];
    changes: readonly DesignProposalChange[];
    why?: string;
}>;

/** The proposed frame: the scene reducer applied to a copy, with each changed layer outlined and numbered. */
export function designProposedFrame(work: DesignWorkV1, proposal: DesignProposalReviewItem): DesignWorkV1 | null {
    const frame = work.frames[proposal.target.frameId];
    if (!frame) return null;
    return editDesignWorkLayers(work, proposal.target.frameId, proposal.operations, frame.frameRevision + 1).work;
}

type DesignProposalView = 'side' | 'slider' | 'before' | 'after';
const PAGE_VIEWS = [['side', say('plugins.design.ui.sideBySide', 'Side by side'), 'split'], ['slider', say('plugins.design.ui.slider', 'Slider'), 'slider']] as const;
const PHONE_VIEWS = [['before', say('plugins.design.ui.before', 'Before')], ['slider', say('plugins.design.ui.compare', 'Compare')], ['after', say('plugins.design.ui.after', 'After')]] as const;

/** The shared two-picture viewer in the editor's own colours. */
export const DESIGN_COMPARISON_COLORS: HappierPictureComparisonColors = {
    text: 'var(--dce-text)', secondaryText: 'var(--dce-text2)', inset: 'var(--dce-well)', edge: 'var(--dce-divider)',
    mark: 'var(--dce-mark)', onMark: 'var(--dce-on-accent)', handle: '#fff', onHandle: '#222',
};

/** A proposal in the design's place: before and after, each change by name, and the person's decision. */
export function DesignProposalReview(props: DesignPanelPreview & {
    proposal: DesignProposalReviewItem;
    drawingVersion?: number;
    placement: 'page' | 'phone';
    modeId: string | null;
    canDecide: boolean;
    onDecide: (decision: 'accept' | 'decline') => void;
    onClose: () => void;
    onRequestTweak?: () => void;
    nextProposal?: { label: string; open: () => void };
    /** Takes the person's words back to the agent that drew this; its next proposal comes back here. */
    onAskForAnotherChange?: (text: string, resumed?: DesignProposalAskSubmission) => Promise<DesignCommentSubmissionResult | undefined>;
    pendingAsk?: DesignHandoff;
    askDraft?: Readonly<{ text: string; submission?: DesignProposalAskSubmission; change: (text: string, submitted?: string) => boolean }>;
    onRefineLatest?: () => Promise<boolean>;
    /** Unlocks the part that refused the change. */
    onUnlock?: (nodeId: string) => void;
}) {
    const { proposal, onAskForAnotherChange, onUnlock } = props;
    const phone = props.placement === 'phone';
    // A new title leaves the drawing the change was made for.
    const stale = proposal.target.baseRevision.bodyVersion !== proposal.currentRevision.bodyVersion;
    const drawingVersion = props.drawingVersion ?? proposal.currentRevision.bodyVersion;
    const matchingDrawing = drawingVersion === proposal.target.baseRevision.bodyVersion;
    const needsLatestDrawing = drawingVersion !== proposal.currentRevision.bodyVersion && props.onRefineLatest;
    const { after, refusal } = useMemo(() => {
        if (stale || !matchingDrawing) return { after: null, refusal: undefined };
        try {
            return { after: designProposedFrame(props.work, proposal), refusal: undefined };
        } catch (error) {
            // Preview the edit owner's result; proposal decisions still go through the Action owner.
            return { after: null, refusal: isPluginError(error) ? error.data : undefined };
        }
    }, [props.work, proposal, stale, matchingDrawing]);
    const locked = refusal?.code === 'design_layer_locked';
    const [chosenView, setView] = useState<DesignProposalView>(phone ? 'slider' : 'side');
    // Without an After there is nothing to compare: the design as it is, and why.
    const view = after ? chosenView : 'before';
    const [selectedChange, setSelectedChange] = useState<number>();
    const [asking, setAsking] = useState(false);
    const [localAsk, setLocalAsk] = useState<string>();
    const ask = localAsk ?? props.askDraft?.text ?? '';
    const setAsk = (text: string, submitted?: string) => {
        if (props.askDraft?.change(text, submitted) === false) return false;
        setLocalAsk(text);
        return true;
    };
    const [asked, setAsked] = useState<DesignTellStatus | null>(null);
    const askStatus = props.pendingAsk ? designTellStatus({ accepted: false, handoff: props.pendingAsk }, true, true) : asked;
    const askField = useRef<HTMLTextAreaElement>(null);
    const askButton = useRef<HTMLButtonElement>(null);
    useGrowingField(askField, asking ? ask : '');
    const openAsk = (text = ask) => {
        if (text !== ask) setAsk(text);
        setAsked(null);
        setAsking(true);
    };
    const closeAsk = (status: DesignTellStatus | null = null) => {
        flushSync(() => { setAsking(false); setAsked(status); });
        (askButton.current ?? pageRef.current)?.focus({ preventScroll: true });
    };
    const sendAsk = async (resumed?: DesignProposalAskSubmission) => {
        const text = resumed?.text ?? ask;
        if (!onAskForAnotherChange || !text.trim() || props.pendingAsk || asked?.tone === 'busy') return;
        setAsked({ tone: 'busy', text: say('plugins.design.ui.sending', 'Sending…') });
        const result = await onAskForAnotherChange(text, resumed).catch(() => undefined);
        const status = designTellStatus(result, true, true);
        if (!result?.accepted) return setAsked(status);
        const cleared = setAsk('', text);
        if (cleared && !resumed) closeAsk(status);
        else setAsked(status);
    };
    const resumeAsk = useEffectEvent((submission: DesignProposalAskSubmission) => { void sendAsk(submission); });
    const submission = props.askDraft?.submission;
    useEffect(() => {
        if (submission) resumeAsk(submission);
    }, [submission]);
    const pageRef = useRef<HTMLElement>(null);
    const bodyRef = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        pageRef.current?.focus({ preventScroll: true });
    }, []);
    // A phone shows the design at a readable size, so the change being looked at is brought into view.
    useEffect(() => {
        if (!phone || view === 'before') return;
        const frame = requestAnimationFrame(() => {
            const body = bodyRef.current;
            const mark = body?.querySelector('.dpc-mark')?.getBoundingClientRect();
            if (!body || !mark) return;
            const box = body.getBoundingClientRect();
            if (mark.top >= box.top && mark.bottom <= box.bottom) return;
            body.scrollTop += mark.top + Math.min(mark.height, box.height) / 2 - (box.top + box.height / 2);
        });
        return () => cancelAnimationFrame(frame);
    }, [phone, view, selectedChange]);
    // Each change is numbered on the After frame, matching the change list under it. Reworded text has no box of its own,
    // so its number sits on the element that draws it, together with any other change to that element.
    const marks = useMemo(() => {
        const tree = props.work.frames[proposal.target.frameId]?.layerTree;
        const byLayer = new Map<string, number[]>();
        proposal.changes.forEach(({ nodeId }, index) => {
            if (selectedChange !== undefined && selectedChange !== index) return;
            const layer = tree?.nodes[nodeId]?.kind === 'text' ? designLayerLocation(tree, nodeId)?.parentId ?? nodeId : nodeId;
            byLayer.set(layer, [...byLayer.get(layer) ?? [], index + 1]);
        });
        return [...byLayer].map(([nodeId, numbers]) => ({ nodeId, label: numbers.join(', ') }));
    }, [props.work, proposal.target.frameId, proposal.changes, selectedChange]);
    const viewport = designPreviewViewport(props.work, proposal.target.frameId, phone, proposal.target.viewportId);
    const side = (work: DesignWorkV1, label: string, detail: string, marked: boolean): HappierPictureComparisonSide => ({
        label, detail, size: viewport,
        picture: { draw: markFloor => (
            <DesignFramePreview work={work} frameId={proposal.target.frameId} modeId={props.modeId} height="100%" reflow={phone}
                viewportId={proposal.target.viewportId} resolveAsset={props.resolveAsset} fonts={props.fonts}
                {...(marked ? { marks } : {})} {...(markFloor === undefined ? {} : { markFloor })} />
        ) },
    });
    const before = side(props.work, say('plugins.design.ui.before', 'Before'), say('plugins.design.ui.revision', 'version {revision}', { revision: drawingVersion }), false);
    const proposed = side(after ?? props.work, say('plugins.design.ui.after', 'After'), say('plugins.design.ui.proposal', 'proposal'), true);
    const count = proposal.changes.length;
    const headingHere = count ? sayCount(count, ['plugins.design.ui.1ChangeProposed', '1 change proposed'], ['plugins.design.ui.changesProposed', '{count} changes proposed']) : say('plugins.design.ui.newChangesProposed', 'New changes proposed');
    const proposedFor = { frame: proposal.frameTitle };
    const heading = phone ? headingHere : count
        ? sayCount(count, ['plugins.design.ui.1ChangeProposedFor', '1 change proposed for {frame}'], ['plugins.design.ui.changesProposedFor', '{count} changes proposed for {frame}'], proposedFor)
        : say('plugins.design.ui.newChangesProposedFor', 'New changes proposed for {frame}', proposedFor);
    const basis = say('plugins.design.ui.basedOnRevision', 'based on version {bodyVersion}', { bodyVersion: proposal.target.baseRevision.bodyVersion });
    const details = refusal?.details;
    const lockedNodeId = locked && isRecord(details) && typeof details.nodeId === 'string' ? details.nodeId : null;
    const previewReason = readableDesignMessage(refusal?.message);
    const lockedName = lockedNodeId === null ? null
        : { id: lockedNodeId, name: designLayerName(props.work.frames[proposal.target.frameId]!, lockedNodeId) };
    const sendingAsk = asked?.tone === 'busy';
    const choices = (
        <Segmented<DesignProposalView> name={say('plugins.design.ui.compare', 'Compare')} value={view} options={phone ? PHONE_VIEWS : PAGE_VIEWS} onPick={setView} />
    );
    return (
        <section ref={pageRef} className={`dce-propview ${props.placement}`} aria-label={say('plugins.design.ui.proposal2', 'Proposal')} tabIndex={-1}
            onKeyDown={(event) => {
                // The canvas under the review moves and deletes layers on the same keys.
                event.stopPropagation();
                if (event.key !== 'Escape') return;
                event.preventDefault();
                props.onClose();
            }}>
            {phone ? (
                <button type="button" className="dce-btn ghost back" aria-label={say('plugins.design.ui.closeReview', 'Close review')} onClick={props.onClose}>
                    <DesignIcon name="back" size={18} />{proposal.frameTitle}
                </button>
            ) : null}
            <header className="dce-propbar">
                <span className="dce-av agent lg"><DesignIcon name="sparkle" size={14} /></span>
                <div className="x">
                    <b>{heading}</b>
                    <span>{proposal.proposer} · {basis}</span>
                </div>
                {phone || !after ? null : choices}
                {phone ? null : <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.closeReview', 'Close review')} onClick={props.onClose}><DesignIcon name="x" /></button>}
            </header>
            {props.nextProposal ? <button type="button" className="dce-btn secondary" onClick={props.nextProposal.open}>{props.nextProposal.label}</button> : null}
            {phone && after ? choices : null}
            <div ref={bodyRef} className="dce-propbody">
                {!stale && !after ? (
                    <div className="dce-proprefused" role="alert">
                        <DesignIcon name={locked ? 'lock' : 'alert'} size={16} />
                        <div>
                            <b>{lockedName ? say('plugins.design.ui.isLocked', '{name} is locked.', { name: lockedName.name }) : say('plugins.design.ui.theProposalPreviewIsUnavailable', 'The proposal preview is unavailable.')}</b>
                            {lockedName ? <span>{say('plugins.design.ui.askTheAgentToAdjust', 'Ask the agent to adjust the surrounding layout, or unlock {name} to change it.', { name: lockedName.name })}</span>
                                : previewReason ? <span>{previewReason}</span> : null}
                            {lockedName && props.canDecide && (onAskForAnotherChange || onUnlock) ? (
                                <span className="ac">
                                    {onAskForAnotherChange ? <button type="button" className="dce-btn secondary" onClick={() => openAsk(say('plugins.design.ui.adjustTheSurroundingLayoutAnd', 'Adjust the surrounding layout and leave {name} unchanged.', { name: lockedName.name }))}>{say('plugins.design.ui.adjustAroundIt', 'Adjust around it')}</button> : null}
                                    {onUnlock ? <button type="button" className="dce-btn ghost" onClick={() => onUnlock(lockedName.id)}><DesignIcon name="unlock" size={14} />{say('plugins.design.ui.unlock2', 'Unlock {name}', { name: lockedName.name })}</button> : null}
                                </span>
                            ) : null}
                        </div>
                    </div>
                ) : null}
                {stale ? null : <div className={view === 'side' ? 'dce-propside' : 'dce-propone'}>
                    <HappierPictureComparison testID="design-comparison" before={before} after={proposed} view={view} colors={DESIGN_COMPARISON_COLORS}
                        {...(phone ? { captionBackdrop: 'var(--dce-base)' } : { maxHeight: 520 })}
                        sliderLabel={say('plugins.design.ui.compareBeforeAndAfter', 'Compare before and after')} />
                </div>}
                <div className="dce-propchanges">
                    {proposal.changes.map((change, index) => (
                        <button key={`${change.nodeId}-${index}`} type="button" className="chg"
                            aria-pressed={selectedChange === index} onClick={() => setSelectedChange(selectedChange === index ? undefined : index)}>
                            <span className="num">{index + 1}</span><span><b>{change.label}</b><em>{change.detail}</em></span>
                        </button>
                    ))}
                    {proposal.why ? <p className="why"><b>{say('plugins.design.text.why', 'Why')}</b> · {proposal.why}</p> : null}
                </div>
            </div>
            {asking ? (
                <footer className="dce-propfoot ask">
                    <div className="field">
                        <div className="compose">
                            <textarea ref={askField} className="dce-prompt" rows={1} value={ask} readOnly={sendingAsk} autoFocus
                                aria-label={say('plugins.design.ui.askForAnotherChange', 'Ask for another change')} placeholder={say('plugins.design.ui.whatShouldChange', 'What should change?')}
                                onChange={(event) => { setAsk(event.target.value); setAsked(null); }}
                                onKeyDown={(event) => {
                                    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void sendAsk(); }
                                    if (event.key !== 'Escape') return;
                                    // Escape leaves the field first, and the review with the next press.
                                    event.stopPropagation();
                                    closeAsk();
                                }} />
                            {phone ? <button type="button" className="send" aria-label={say('plugins.design.ui.send', 'Send')} disabled={!ask.trim() || sendingAsk || Boolean(props.pendingAsk)} onClick={() => void sendAsk()}><DesignIcon name="arrowUp" size={15} /></button> : null}
                        </div>
                        {askStatus && (!sendingAsk || props.pendingAsk) ? <p role="alert">{askStatus.text}</p> : null}
                    </div>
                    <button type="button" className="dce-btn ghost" disabled={sendingAsk} onClick={() => { setAsk(''); closeAsk(); }}>{say('plugins.design.ui.cancel', 'Cancel')}</button>
                    {phone ? null : <button type="button" className="dce-btn primary" disabled={!ask.trim() || sendingAsk || Boolean(props.pendingAsk)} onClick={() => void sendAsk()}>
                        <DesignIcon name="arrowUp" size={14} />{say('plugins.design.ui.send', 'Send')}</button>}
                </footer>
            ) : (
                <footer className="dce-propfoot">
                    {askStatus ? <span className="st" role="status"><DesignIcon name={askStatus.tone === 'waiting' ? 'history' : 'check'} size={14} />{askStatus.text}</span> : stale
                        ? <span className="st warn"><DesignIcon name="history" size={14} />{say('plugins.design.ui.basedOnRevisionTheWork', 'Based on version {bodyVersion} · the design is now at {bodyVersion2}', { bodyVersion: proposal.target.baseRevision.bodyVersion, bodyVersion2: proposal.currentRevision.bodyVersion })}</span>
                        : props.canDecide && after ? <span className="st"><DesignIcon name="checkCircle" size={14} />{say('plugins.design.ui.acceptingSavesRevision', 'Accepting saves version {value}', { value: proposal.currentRevision.bodyVersion + 1 })}</span> : null}
                    <span className="sp" />
                    {props.canDecide ? (
                        <>
                            <button type="button" className="dce-btn ghost" onClick={() => props.onDecide('decline')}>{say('plugins.design.ui.decline', 'Decline')}</button>
                            {needsLatestDrawing
                                ? <button type="button" className="dce-btn primary" onClick={async () => { if (await needsLatestDrawing() && stale && onAskForAnotherChange) openAsk(); }}>{say('plugins.design.ui.refineLatest', 'Refine latest')}</button>
                                : onAskForAnotherChange && !lockedName ? <button ref={askButton} type="button" className={`dce-btn ${stale ? 'primary' : 'secondary'}`} onClick={() => openAsk()}>{say('plugins.design.ui.askForAnotherChange', 'Ask for another change')}</button> : null}
                            {props.onRequestTweak ? <button type="button" className={`dce-btn ${stale ? 'primary' : 'secondary'}`} onClick={props.onRequestTweak}>{stale ? say('plugins.design.ui.askToUpdateIt', 'Ask {proposer} to update it', { proposer: proposal.proposer }) : say('plugins.design.ui.requestTweak', 'Request tweak')}</button> : null}
                            {after ? <button type="button" className="dce-btn primary" onClick={() => props.onDecide('accept')}><DesignIcon name="check" size={14} />{say('plugins.design.ui.accept', 'Accept')}</button> : null}
                        </>
                    ) : <span className="dce-none">{say('plugins.design.ui.onlyPeopleWhoCanEdit', 'Only people who can edit this design decide proposals.')}</span>}
                </footer>
            )}
        </section>
    );
}

/** Pins sit at a layer's top-right corner; the overlay paints them from the canvas store, so this only names them. */
export function designPinLabel(thread: DesignCommentThread): string {
    return thread.messages[0]?.author.initials ?? '•';
}

export const DESIGN_COLLABORATION_CSS = `
.dce-pres{display:inline-flex;align-items:center;margin-right:4px}
.dce-pres.stale{opacity:.45;filter:grayscale(1)}
.dce-av{overflow:hidden}
.dce-av img{width:100%;height:100%;object-fit:cover}
.dce-av.more{background:var(--dce-field);color:var(--dce-text2)}
.dce-av.agent{background:var(--dce-base);color:var(--dce-text);box-shadow:0 0 0 2px var(--dce-base),inset 0 0 0 1px var(--dce-border)}
.dce-av.sm{width:22px;height:22px;border-radius:11px;font-size:9px;flex:none;display:grid;place-items:center;color:var(--dce-on-accent);box-shadow:none}
.dce-av.sm.more{color:var(--dce-text2)}
.dce-av.sm.agent{color:var(--dce-text);box-shadow:inset 0 0 0 1px var(--dce-border)}
.dce-av.lg{width:28px;height:28px;border-radius:14px;flex:none;display:grid;place-items:center}
.dce-cms{display:flex;flex-direction:column;overflow-y:auto;min-height:0}
.dce-cms>.dce-seg{flex:none;align-self:flex-start;margin:4px 4px 8px}
.dce-sheet .dce-cms>.dce-seg{align-self:stretch}
.dce-cm{display:flex;gap:10px;padding:10px 8px;border-radius:8px;text-align:left;width:100%}
.dce-cm + .dce-cm{margin-top:2px}
.dce-cm:is(:hover,.on){background:var(--dce-row-sel)}
.dce-cm .n{width:20px;height:20px;border-radius:10px;flex:none;display:grid;place-items:center;background:var(--dce-text);color:var(--dce-base);font-size:var(--dce-micro-size);font-weight:var(--dce-semi);margin-top:1px}
.dce-cm .x{flex:1;min-width:0;display:flex;flex-direction:column}
.dce-cm .h{display:flex;flex-wrap:wrap;align-items:center;gap:2px 6px}
.dce-cm .h .dce-av{width:18px;height:18px;border-radius:9px;font-size:7px}
.dce-cm .h b{font-size:var(--dce-meta-size);font-weight:var(--dce-semi)}
.dce-cm .h .tm{white-space:nowrap;color:var(--dce-text3);font-size:var(--dce-meta-size)}
.dce-cm .p{margin-top:4px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;font-size:var(--dce-body-size);line-height:var(--dce-body-line)}
.dce-cm .f{margin-top:2px;font-size:var(--dce-meta-size);color:var(--dce-text3)}
.dce-cm .f i{font-style:normal;margin:0 4px}
.dce-cm .h .rel,.dce-thread .who .rel,.dce-react .who-reacted .rel{font-size:var(--dce-micro-size);color:var(--dce-text2);padding:0 6px;border-radius:4px;background:var(--dce-field);white-space:nowrap}
.dce-cm .n.dot{background:radial-gradient(circle,var(--dce-text3) 2.5px,transparent 3px)}
.dce-cm.hid .p,.dce-thread .msg.hid p{color:var(--dce-text3)}
.dce-cmh{padding:14px 8px 6px;font-size:var(--dce-meta-size);color:var(--dce-text3)}
.dce-thread .who .mod{display:inline-flex;gap:2px;opacity:0}
.dce-thread .msg:hover .mod,.dce-thread .msg:focus-within .mod{opacity:1}
.dce-touch .dce-thread .who .mod{opacity:1}
.dce-thread .who .mod .dce-ib{width:24px;height:24px}
.dce-thread .em{font-size:var(--dce-meta-size);color:var(--dce-text3)}
.dce-pin{position:absolute;padding:3px;border-radius:14px 14px 14px 3px;background:var(--dce-base);box-shadow:0 0 0 1px color-mix(in srgb,var(--dce-text) 12%,transparent),0 3px 10px rgba(0,0,0,.16);display:grid;pointer-events:auto;cursor:pointer;transform:translate(-30%,-80%)}
.dce-pin span{width:20px;height:20px;border-radius:10px;display:grid;place-items:center;font-size:8px;font-weight:var(--dce-semi);color:var(--dce-on-accent)}
.dce-pin:has(em){grid-auto-flow:column;align-items:center;gap:4px;padding-inline-end:7px}
.dce-pin em{font-style:normal;font-size:var(--dce-micro-size);font-weight:var(--dce-semi);color:var(--dce-text2);font-variant-numeric:tabular-nums}
.dce-pin.on{box-shadow:0 0 0 2px var(--dce-sel),0 3px 10px rgba(0,0,0,.16)}
.dce-pin span.agent{background:var(--dce-base);color:var(--dce-text);box-shadow:inset 0 0 0 1px var(--dce-border)}
.dce-thread{width:300px;max-width:calc(100% - 16px);border-radius:16px;display:flex;flex-direction:column;overflow:hidden}
.dce-thread.sheet{width:100%;max-width:none;min-height:0;border-radius:0;overflow-y:auto}
.dce-thread>:not(.msgs),.dce-thread.sheet>*{flex:none}
.dce-thread.sheet .msgs{max-height:none;overflow:visible}
.dce-thread .th{display:flex;align-items:center;gap:6px;padding:8px 8px 4px 14px}
.dce-thread .th .sp{flex:1}
.dce-thread .where{display:inline-flex;align-items:center;gap:6px;min-width:0;height:24px;font-size:var(--dce-meta-size);font-weight:var(--dce-medium);color:var(--dce-text2)}
.dce-thread .where svg{color:var(--dce-text3)}
.dce-thread .msgs{display:flex;flex-direction:column;gap:12px;padding:8px 14px;min-height:0;max-height:380px;overflow-y:auto}
.dce-thread .msg{display:flex;gap:8px}
.dce-thread .who{display:flex;align-items:center;gap:6px}
.dce-thread .who b{font-size:var(--dce-body-size);font-weight:var(--dce-semi)}
.dce-thread .who .tm{font-size:var(--dce-meta-size);color:var(--dce-text3);font-variant-numeric:tabular-nums}
.dce-thread .body{flex:1;min-width:0}
.dce-thread p{margin:2px 0 0;font-size:var(--dce-body-size);line-height:var(--dce-body-line)}
.dce-thread.sheet p,.dce-thread.sheet .who b{font-size:var(--dce-label-size);line-height:var(--dce-label-line)}
.dce-thread .reactions{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px;font-size:var(--dce-meta-size)}
.dce-thread .reactions>span,.dce-thread .reactions button{padding:1px 6px;border:0;border-radius:12px;background:var(--dce-field);font:inherit;color:inherit}
.dce-thread .reactions .mine{box-shadow:inset 0 0 0 1px var(--dce-accent)}
.dce-thread .reactions button.react{display:inline-grid;place-items:center;padding:1px 4px;background:transparent;color:var(--dce-text3)}
.dce-thread .reactions button.react:hover,.dce-thread .reactions button.react:focus-visible{background:var(--dce-field)}
.dce-thread.sheet .reactions>div>button,.dce-thread.sheet .reactions button.react{min-width:36px;min-height:32px;border-radius:16px}
.dce-react{width:auto;max-width:264px}
.dce-react .quick{display:flex;gap:2px}
.dce-react .quick button{display:grid;place-items:center;width:32px;height:32px;padding:0;border:0;border-radius:8px;background:transparent;font:inherit;font-size:18px;line-height:1;color:inherit}
.dce-thread.sheet .dce-react{max-width:none}
.dce-thread.sheet .dce-react .quick button{width:40px;height:40px}
.dce-react .quick button:hover,.dce-react .quick button[aria-pressed=true]{background:var(--dce-field)}
.dce-react .quick .more{color:var(--dce-text2)}
.dce-react .who-reacted{display:grid;gap:6px;margin:4px 0 0;padding:8px 8px 6px;border-top:1px solid var(--dce-divider);list-style:none;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dce-react .who-reacted li{display:flex;gap:8px}
.dce-react .who-reacted .people{display:grid;gap:4px;padding:0;list-style:none}
.dce-react .who-reacted .people li{align-items:center}
/* A picture can come without a size of its own (SVG), which leaves a sticker's button empty. */
.dce-expr-img{display:block;width:72px;height:72px;object-fit:contain}
.dce-expr-img.emoji{display:inline-block;width:1.4em;height:1.4em;vertical-align:-.3em}
.dce-expr-suggestions{display:flex;flex-direction:column;flex:none;max-height:180px;margin:0 8px 8px;overflow-y:auto}
.dce-thread .aud{display:flex;flex-direction:column;gap:6px;padding:4px 12px 10px}
.dce-thread .aud p{display:flex;gap:6px;margin:0;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dce-thread .aud svg{flex:none;margin-top:2px;color:var(--dce-text3)}
:is(.dce-thread,.dce-propfoot) .compose{display:flex;align-items:flex-end;gap:6px;margin:0 12px 12px;padding:6px;border-radius:12px;background:var(--dce-field);box-shadow:inset 0 0 0 1px var(--dce-border)}
:is(.dce-thread,.dce-propfoot) .compose:focus-within{box-shadow:inset 0 0 0 1px var(--dce-text3)}
:is(.dce-thread,.dce-propfoot) .compose .dce-prompt{flex:1;min-width:0;height:28px;max-height:140px;padding:4px;border:0;outline:none;box-shadow:none;background:none;resize:none;overflow-y:auto;line-height:var(--dce-label-line);font-size:var(--dce-label-size);font-family:inherit}
.dce-thread .tell{display:flex;align-items:flex-start;gap:6px;margin:-4px 14px 12px;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dce-thread .tell svg,.dce-thread .tell i{flex:none;margin-top:2px}
.dce-thread .tell.done svg{color:var(--happier-plugin-color-success)}
.dce-thread .tell.failed svg{color:var(--happier-plugin-color-danger)}
.dce-thread.sheet :is(.th,.msgs,.aud){padding-inline:0}
:is(.dce-thread,.dce-propfoot) .compose:focus-within{box-shadow:inset 0 0 0 1px var(--dce-accent)}
.dce-thread.sheet .compose{margin:0 0 12px;padding:8px}
.dce-thread.sheet .compose .dce-prompt{font-size:16px}
.dce-thread .msg[data-focused-comment]{outline:1px solid var(--dce-accent);outline-offset:3px;border-radius:4px}
.dce-thread.sheet .tell{margin:0 0 12px}
.dce-tell-drawing{display:flex;align-items:flex-start;gap:8px;min-width:0;margin:0 0 8px;padding:8px;border-radius:8px;background:var(--dce-row-sel);color:var(--dce-text2);font-size:var(--dce-meta-size);overflow-wrap:anywhere}
.dce-tell-drawing img{display:block;max-width:45%;max-height:120px;object-fit:contain;object-position:top left;border-radius:4px}
.dce-tell-drawing .dce-ib{flex:none;margin-inline-start:auto}
.dce-feedback-actions{display:grid;gap:4px;padding-block-end:8px}
.dce-feedback-actions .dce-btn{justify-content:center;min-height:44px}
.dce-touch .dce-thread .aud .dce-seg button{height:36px}
.dce-touch .dce-expr-suggestions .dce-mi2{height:44px}
.dce-touch .dce-thread .send,.dce-touch .dce-thread .compose .dce-ib{position:relative}
.dce-touch .dce-thread .send::after,.dce-touch .dce-thread .compose .dce-ib::after{content:'';position:absolute;inset:-8px}
:is(.dce-thread,.dce-propfoot) .send{width:28px;height:28px;border-radius:14px;display:grid;place-items:center;background:var(--dce-text);color:var(--dce-base);flex:none}
:is(.dce-thread,.dce-propfoot) .send:disabled{background:var(--dce-field);color:var(--dce-text3)}
.dce-propview{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;background:var(--dce-base);outline:none;animation:dce-prop-in 180ms var(--dce-ease)}
@keyframes dce-prop-in{from{opacity:0;transform:translateY(6px)}}
.dce-propbar{display:flex;align-items:center;gap:12px;height:64px;padding:0 16px 0 12px;border-bottom:1px solid var(--dce-divider);flex:none}
.dce-propbar .x{flex:1;min-width:0;display:flex;flex-direction:column}
.dce-propbar .x>*{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dce-propbar .x b{font-size:var(--dce-label-size);line-height:var(--dce-label-line);font-weight:var(--dce-semi)}
.dce-propbar .x span{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dce-propbar .dce-seg{flex:none}
.dce-propbody{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;gap:20px;padding:24px;overflow:auto;overscroll-behavior:contain}
.dce-propbody>*{flex:none}
.dpc-mark{position:absolute;pointer-events:none;border-radius:4px;box-shadow:0 0 0 2px var(--dce-sel)}
.dpc-mark b{position:absolute;left:-9px;top:-9px;min-width:18px;height:18px;padding:0 4px;box-sizing:border-box;white-space:nowrap;border-radius:9px;display:grid;place-items:center;background:var(--dce-sel);color:var(--dce-on-accent,#fff);font-size:var(--dce-micro-size);font-weight:var(--dce-semi)}
.dce-propside,.dce-propone{width:100%}
.dce-propside{max-width:1024px}
.dce-propchanges{display:flex;flex-wrap:wrap;gap:12px 24px;width:100%;max-width:1024px}
.dce-propchanges>*{flex:1 1 0;min-width:200px;margin:0;border-top:1px solid var(--dce-divider);padding:10px 0 0;font-size:var(--dce-body-size);line-height:var(--dce-body-line);color:var(--dce-text2);text-align:start;text-wrap:pretty}
.dce-propchanges .chg{display:flex;align-items:flex-start;gap:10px}
.dce-propchanges .chg[aria-pressed=true]{border-top-color:var(--dce-sel)}
.dce-propchanges .num{width:18px;height:18px;border-radius:9px;flex:none;display:grid;place-items:center;background:var(--dce-sel);color:#fff;font-size:var(--dce-micro-size);font-weight:var(--dce-semi);font-variant-numeric:tabular-nums}
.dce-propchanges .chg > span:last-child{display:flex;flex-direction:column;min-width:0}
.dce-propchanges .chg b{font-weight:var(--dce-medium);color:var(--dce-text)}
.dce-propchanges .chg em{font-style:normal}
.dce-propchanges .why b{color:var(--dce-text);font-weight:var(--dce-medium)}
.dce-proprefused{display:flex;gap:10px;width:100%;max-width:560px;padding:12px;border-radius:12px;background:color-mix(in srgb,var(--happier-plugin-color-attention,#C77700) 8%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--happier-plugin-color-attention,#C77700) 22%,transparent);font-size:var(--dce-body-size);line-height:var(--dce-body-line);color:var(--dce-text2)}
.dce-proprefused>svg{flex:none;margin-top:2px;color:var(--happier-plugin-color-attention,#C77700)}
.dce-proprefused div{display:flex;flex-direction:column;gap:2px}
.dce-proprefused b{font-weight:var(--dce-semi);color:var(--dce-text)}
.dce-proprefused .dce-btn{color:var(--dce-text)}
.dce-proprefused .ac{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.dce-propfoot{display:flex;align-items:center;gap:8px;min-height:60px;padding:8px 20px;border-top:1px solid var(--dce-divider);flex:none}
.dce-propfoot .dce-btn{height:32px;padding:0 10px;font-size:var(--dce-body-size)}
.dce-propfoot .dce-btn.ghost{color:var(--dce-text2)}
.dce-propfoot .sp{flex:1}
.dce-propfoot.ask{align-items:flex-start;padding-block:14px}
.dce-propfoot .field{flex:1;min-width:0}
.dce-propfoot .compose{margin:0;padding:2px 6px}
.dce-propfoot .field p{margin:4px 2px 0;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--happier-plugin-color-danger,#E5484D)}
.dce-propfoot .st{display:inline-flex;align-items:center;gap:6px;min-width:0;font-size:var(--dce-body-size);color:var(--dce-text2);font-variant-numeric:tabular-nums}
.dce-propfoot .st svg{flex:none}
.dce-propfoot .st.warn svg{color:var(--happier-plugin-color-attention,#C77700)}
.dce-propview.phone{position:absolute;inset:0;z-index:30;padding-top:env(safe-area-inset-top,0px)}
.dce-propview.phone>.back{align-self:flex-start;height:44px;padding:0 12px 0 8px;font-size:15px;font-weight:var(--dce-regular);color:var(--dce-text)}
.dce-propview.phone .dce-propbar{height:auto;padding:4px 16px 8px;border:0}
.dce-propview.phone>.dce-seg{flex:none;margin:0 16px 8px}
.dce-propview.phone .dce-propbody{gap:16px;padding:8px 16px 20px}
.dce-propview.phone .dce-propchanges{flex-direction:column;gap:0}
.dce-propview.phone .dce-propchanges>*{flex:none;padding:12px 0}
.dce-propview.phone .dce-propfoot{flex-direction:column;align-items:stretch;gap:8px;padding:12px 16px calc(12px + env(safe-area-inset-bottom,0px))}
.dce-propview.phone .dce-propfoot .sp{display:none}
.dce-propview.phone .dce-propfoot .dce-btn{height:44px;justify-content:center;border-radius:12px;font-size:var(--dce-label-size)}
.dce-propview.phone .dce-propfoot :is(.primary,.st){order:-1}
.dce-propview.phone .dce-propfoot .st{order:-2;justify-content:center}
.dce-propview.phone .dce-propfoot .ghost{order:1}
.dce-propview.phone .dce-propfoot.ask{flex-direction:row}
.dce-propview.phone .dce-propfoot .compose{padding:8px}
.dce-propview.phone .dce-propfoot .compose .dce-prompt{font-size:16px}
@media (prefers-reduced-motion:reduce){.dce-propview{animation:none}}
.dce-propchip{flex:none;white-space:nowrap;display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border-radius:14px;font-size:var(--dce-body-size);font-weight:var(--dce-medium);background:color-mix(in srgb,var(--happier-plugin-color-attention,#C77700) 12%,transparent);color:var(--dce-text)}
.dce-touch > .dce-propchip{position:absolute;z-index:20;top:calc(env(safe-area-inset-top,0px) + 68px);left:50%;transform:translateX(-50%);max-width:calc(100% - 24px);box-shadow:var(--dce-rim);background:linear-gradient(color-mix(in srgb,var(--happier-plugin-color-attention,#C77700) 12%,transparent) 0 0),var(--dce-float)}
.dce-propchip .short{display:none}
.dce-propchip i{width:7px;height:7px;border-radius:4px;background:var(--happier-plugin-color-attention,#C77700)}
.dce-frozen{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border-radius:13px;background:var(--dce-field);font-size:var(--dce-meta-size);color:var(--dce-text2)}
`;
