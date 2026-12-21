/**
 * Working on a Design together (Lab 3): who is here, comments pinned to layers, and agent edit proposals.
 *
 * Presence is the server's pushed room snapshot (`watchPresence`), shown as a stack; nothing here polls or keeps a
 * timer. Comments are Discussion threads anchored to a layer of a frame (`CanvasNodeRefV1`): an avatar pin on the
 * layer opens its thread; Ask agent hands the thread to a Session. A proposal (`CanvasEditProposalV1`) is reviewed
 * before and after, side by side or with a slider; only a person decides it, through `proposals/decide`, and a
 * proposal made against an older revision can be declined or sent back, never accepted.
 */
import { Fragment, createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/plugin-sdk/actions';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { formatExpressionFallbackV1, type DiscussionMessagePartV1, type readDiscussionMessageExpressionV1 } from '@happier-dev/plugin-sdk/protocol';
import { summarizeMessageReactions, usePostedGif, type PostedGifResolution } from '@happier-dev/plugin-ui/data';

import { editDesignWorkLayers, type DesignLayerEditV1, type DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import { readableDesignMessage } from '../designMessages.js';
import { DesignFramePreview } from '../designPanelCard.js';
import { DesignIcon } from './designIcons.js';
import { DesignPreviousLinkReviews, type DesignLinkReviewHistoryEntry } from './designLinkReviewHistory.js';
import { useDesignPointerDrag } from './useDesignPointerDrag.js';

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

/** People in the room, the viewer excluded; a withdrawn room (access revoked) shows nobody. */
export function designPresenceViewers(snapshot: DesignPresenceSnapshot, selfAccountId: string | null): readonly DesignPresenceViewer[] {
    if (!snapshot || snapshot.state !== 'active') return [];
    return snapshot.viewers.filter(({ account }) => account.accountId !== selfAccountId).map(({ account, typing }) => {
        const name = account.name || [account.firstName, account.lastName].filter(Boolean).join(' ') || account.username || 'Someone';
        const initials = name.split(/\s+/u).map((part) => part[0] ?? '').join('').slice(0, 2).toUpperCase();
        let hash = 0;
        for (const char of account.accountId) hash = (hash * 31 + char.charCodeAt(0)) | 0;
        return { id: account.accountId, name, initials, color: AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length]!, avatarUrl: account.avatarUrl ?? null, typing };
    });
}

/** The room as a stack: up to four faces, then +N; the agent the viewer sees acting joins at the end. */
export function DesignPresenceStack(props: { viewers: readonly DesignPresenceViewer[]; agentName?: string | null; reconnecting?: boolean }) {
    const source = useContext(DesignPresenceSource);
    const viewers = useSyncExternalStore(source?.subscribe ?? subscribeToStaticSnapshot, source?.getSnapshot ?? (() => props.viewers));
    const shown = viewers.slice(0, 4);
    const more = viewers.length - shown.length;
    if (!shown.length && !props.agentName) return null;
    return (
        <span className={`dce-pres${props.reconnecting ? ' stale' : ''}`} role="group" aria-label={`Here now: ${viewers.map((viewer) => viewer.name).join(', ')}${props.agentName ? `, ${props.agentName}` : ''}`}>
            {shown.map((viewer) => (
                <span key={viewer.id} className="dce-av" style={{ background: viewer.color }} title={viewer.name}>
                    {viewer.avatarUrl ? <img alt="" src={viewer.avatarUrl} /> : viewer.initials}
                </span>
            ))}
            {more > 0 ? <span className="dce-av more">+{more}</span> : null}
            {props.agentName ? <span className="dce-av agent" title={props.agentName}><DesignIcon name="sparkle" size={12} /></span> : null}
        </span>
    );
}

/* ───────── comments ───────── */

export type DesignCommentAuthor = Readonly<{ name: string; initials: string; color: string; agent: boolean; relation?: string }>;
export type DesignCommentExpression = NonNullable<ReturnType<typeof readDiscussionMessageExpressionV1>>;
type MutateDiscussionReaction = NonNullable<PluginUiHostApi['mutateDiscussionReaction']>;
export type DesignReactionChange = Parameters<MutateDiscussionReaction>[0]['change'];
export type DesignCommentPart = Readonly<{ text: string; expression?: DesignCommentExpression }>;
export type DesignCommentDraft = Readonly<{ text: string; expressions?: readonly DesignCommentExpression[] }>;
export type DesignCommentInput = string | DesignCommentDraft;

type DesignCommentExpressionPick = Awaited<ReturnType<NonNullable<PluginUiHostApi['openExpressionPicker']>>>;

export type DesignCommentExpressionHost = Readonly<{
    resolvePackAsset?: (
        ref: Extract<DesignCommentExpression, { kind: 'pack_asset' }>,
    ) => Promise<Readonly<{ mediaType: string; dataUrl: string }> | null>;
    resolveLinkedGif?: (
        ref: Extract<DesignCommentExpression, { kind: 'linked_gif' }>,
        options: Readonly<{ consent: boolean; signal: AbortSignal }>,
    ) => Promise<PostedGifResolution>;
    postedGifAvailability?: Readonly<{
        current(): number | undefined;
        subscribe(listener: () => void): () => void;
    }>;
    openExpressionPicker?: (signal: AbortSignal, mode?: 'react') => Promise<DesignCommentExpressionPick>;
    mutateDiscussionReaction?: MutateDiscussionReaction;
}>;

/** Builds canonical Discussion message parts from either plain text or a rich draft with expressions. */
export function buildDesignCommentParts(draft: DesignCommentInput): readonly DiscussionMessagePartV1[] {
    if (typeof draft === 'string') {
        const trimmed = draft.trim();
        return trimmed ? [{ t: 'text', text: trimmed }] : [];
    }
    const parts: DiscussionMessagePartV1[] = [];
    const trimmed = draft.text.trim();
    if (trimmed) parts.push({ t: 'text', text: trimmed });
    for (const [index, expression] of (draft.expressions ?? []).entries()) {
        const key = expression.kind === 'pack_asset'
            ? `pack:${expression.packId}:${expression.version}:${expression.assetId}`
            : `gif:${expression.providerId}:${expression.vendorId}`;
        parts.push({
            t: 'expression',
            attachment: {
                v: 1,
                instanceId: `expr-${index}-${globalThis.crypto.randomUUID()}`,
                attachment: { pluginId: 'happier.core', localId: 'expression' },
                key,
                value: expression,
                presentation: { label: expression.label, typeLabel: expression.kind === 'linked_gif' ? 'GIF' : 'Expression' },
            },
        });
    }
    return parts;
}

export function designCommentInputText(draft: DesignCommentInput): string {
    return typeof draft === 'string' ? draft : draft.text;
}
export type DesignCommentReaction = NonNullable<DiscussionOpenedMessageV1['reactions']>[number] & Readonly<{ mine?: boolean }>;
export type DesignCommentMessage = Readonly<{
    id: string; author: DesignCommentAuthor; text: string; parts?: readonly DesignCommentPart[]; at: string;
    reactions?: readonly DesignCommentReaction[];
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
    canRestore?: boolean;
    messages: readonly DesignCommentMessage[];
    parent: unknown;
    /** Guest review on the Work's preview link rather than a Work Discussion. */
    source?: 'link';
    /** Home Discussion admitted by the owner review read. */
    reactionDiscussionId?: string;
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
    retry?: () => void;
    selectState?: (state: 'active' | 'archived') => void;
    reopenThread?: (threadId: string) => Promise<void>;
    viewerAccountId?: string | null;
    changeReaction?: (threadId: string, messageId: string, change: DesignReactionChange) => Promise<void>;
    loadMore?: () => void;
    /** Read the guest comments on the Work's preview link; called when the comment list is shown. */
    openLinkReview?: () => void;
    /** Read-only review history from rotated/revoked preview links (`public-review-discussions`). */
    previousLinkReviews?: Readonly<{
        entries: readonly DesignLinkReviewHistoryEntry[];
        hasMore: boolean;
        loading: boolean;
        error?: string | null;
        loadMore?: () => void;
    }>;
}> | null>(null);

function DesignCommentRow(props: { thread: DesignCommentThread; index: number | null; onOpen: (threadId: string) => void }) {
    const { thread } = props;
    const first = thread.messages[0];
    if (!first) return null;
    return (
        <button type="button" role="listitem" className={`dce-cm${first.hidden ? ' hid' : ''}`} onClick={() => props.onOpen(thread.id)}>
            {props.index === null ? <span className="n dot" /> : <span className="n">{props.index}</span>}
            <span className="x">
                <span className="h"><span className="dce-av sm" style={{ background: first.author.color }}>{first.author.initials}</span><b>{first.author.name}</b>
                    {first.author.relation ? <span className="rel">{first.author.relation}</span> : null}<span className="tm">{first.at}</span></span>
                <span className="p">{first.text}</span>
                <span className="f">{thread.where}{thread.messages.length > 1 ? <>{thread.where ? <i>·</i> : null}{thread.messages.length - 1} {thread.messages.length === 2 ? 'reply' : 'replies'}</> : null}</span>
            </span>
        </button>
    );
}

export function DesignCommentsList(props: { threads: readonly DesignCommentThread[]; onOpen: (threadId: string) => void }) {
    const demand = useContext(DesignDiscussionDemand);
    const openLinkReview = demand?.openLinkReview;
    useEffect(() => { openLinkReview?.(); }, [openLinkReview]);
    const resolved = demand?.state === 'archived';
    const shown = props.threads.filter(thread => thread.resolved === resolved);
    const open = shown.filter(thread => !thread.earlier);
    const earlier = shown.filter(thread => thread.earlier);
    const row = (thread: DesignCommentThread, index: number | null) => (
        <Fragment key={thread.id}>
            <DesignCommentRow thread={thread} index={index} onOpen={props.onOpen} />
            {thread.resolved && thread.canRestore && demand?.reopenThread ? <button type="button" className="dce-btn ghost sm" aria-label="Reopen discussion"
                onClick={() => void demand.reopenThread?.(thread.id)}>Reopen</button> : null}
        </Fragment>
    );
    const previousReviews = demand?.previousLinkReviews;
    const hasPreviousReviews = Boolean(previousReviews && (previousReviews.entries.length > 0 || previousReviews.hasMore || previousReviews.loading || previousReviews.error));
    if (!demand?.selectState && !open.length && !earlier.length && !demand?.loadMore && !hasPreviousReviews) return <div className="dce-empty">No comments yet. Press C and click a layer to leave one.</div>;
    let pinned = 0;
    return (
        <div className="dce-cms" role="list">
            {demand?.selectState ? <div className="dce-seg" role="group" aria-label="Discussion state">
                <button type="button" aria-pressed={!resolved} onClick={() => demand.selectState?.('active')}>Open</button>
                <button type="button" aria-pressed={resolved} onClick={() => demand.selectState?.('archived')}>Resolved</button>
            </div> : null}
            {demand?.loading ? <div role="status" className="dce-empty">Loading discussions…</div> : demand?.error ? <div role="alert" className="dce-empty">{demand.error}<button type="button" className="dce-btn ghost" aria-label="Retry discussions" onClick={demand.retry}>Retry</button></div> : null}
            {!demand?.loading && !demand?.error && !open.length && !earlier.length && !demand?.loadMore && !hasPreviousReviews
                ? <div className="dce-empty">{resolved ? 'No resolved discussions.' : 'No comments yet. Press C and click a layer to leave one.'}</div> : null}
            {open.map((thread) => row(thread, thread.unpinned || resolved ? null : ++pinned))}
            {demand?.loadMore ? <button type="button" className="dce-btn ghost" onClick={demand.loadMore}>Load more comments</button> : null}
            {earlier.length ? <div className="dce-cmh" role="presentation">On an earlier version</div> : null}
            {earlier.map((thread) => row(thread, null))}
            {previousReviews ? (
                <DesignPreviousLinkReviews
                    entries={previousReviews.entries}
                    hasMore={previousReviews.hasMore}
                    loading={previousReviews.loading}
                    error={previousReviews.error}
                    onLoadMore={previousReviews.loadMore}
                />
            ) : null}
        </div>
    );
}

function DesignCommentPartView({
    part,
    expressionHost,
}: {
    part: DesignCommentPart;
    expressionHost?: DesignCommentExpressionHost;
}) {
    const [packMedia, setPackMedia] = useState<Readonly<{ mediaType: string; dataUrl: string }> | null | undefined>(undefined);
    const expression = part.expression;
    useEffect(() => {
        let cancelled = false;
        if (expression?.kind === 'pack_asset' && expressionHost?.resolvePackAsset) {
            void expressionHost.resolvePackAsset(expression).then(
                (resolved) => { if (!cancelled) setPackMedia(resolved); },
                () => { if (!cancelled) setPackMedia(null); },
            );
        }
        return () => { cancelled = true; };
    }, [expression, expressionHost]);

    if (expression?.kind === 'pack_asset') {
        if (packMedia?.dataUrl) {
            return <img className="dce-expr-img" src={packMedia.dataUrl} alt={part.text} title={part.text} />;
        }
        return <span>{part.text}</span>;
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
                <button type="button" className="dce-b" data-action="load-gif" onClick={grantConsent}>Load GIF</button>
            </span>
        );
    }
    return <span>{state.label}{state.kind === 'unavailable' ? ' · GIF unavailable' : ''}</span>;
}

function DesignCommentReactions({ reactions, viewerAccountId, expressionHost, changeReaction, pickReaction }: {
    reactions: readonly DesignCommentReaction[];
    viewerAccountId: string | null;
    expressionHost?: DesignCommentExpressionHost;
    changeReaction?: (change: DesignReactionChange) => Promise<void>;
    pickReaction?: () => Promise<DesignCommentExpressionPick | undefined>;
}) {
    const pills = summarizeMessageReactions(reactions, viewerAccountId, null);
    const [pending, setPending] = useState(false);
    const run = async (operation: () => Promise<void>) => {
        setPending(true);
        try { await operation(); }
        finally { setPending(false); }
    };
    if (!pills.length && !pickReaction) return null;
    return (
        <div className="reactions" role="list" aria-label="Reactions">
            {pills.map(({ key, reaction, count, mine, viewerToken }) => {
                const label = reaction.kind === 'unicode' ? reaction.emoji : formatExpressionFallbackV1(reaction);
                const summary = `${label}, ${count} ${count === 1 ? 'reaction' : 'reactions'}${mine ? ', including yours' : ''}`;
                const expression = reaction.kind === 'unicode' ? label
                    : <DesignCommentPartView part={{ text: label, expression: reaction }} expressionHost={expressionHost} />;
                if (changeReaction) {
                    return <div key={key} role="listitem" aria-label={summary}><button type="button" className={mine ? 'mine' : undefined}
                        aria-pressed={mine} aria-label={`${mine ? 'Remove' : 'Add'} reaction ${label}, ${count}`}
                        disabled={pending} onClick={() => void run(() => changeReaction(viewerToken
                            ? { operation: 'remove', equalityToken: viewerToken }
                            : { operation: 'add', reaction }))}>{expression} {count}</button></div>;
                }
                return (
                    <span key={key} role="listitem" className={mine ? 'mine' : undefined} aria-label={summary}>
                        {expression} {count}
                    </span>
                );
            })}
            {pickReaction && changeReaction ? <div role="listitem">
                {/* ☺+ as in Session and Discussion rows (Plan E): a quiet glyph after the pills, opened only on press. */}
                <button type="button" className="react" disabled={pending} aria-label="Add reaction" title="Add reaction"
                    aria-haspopup="dialog" onClick={() => void run(async () => {
                        const picked = await pickReaction();
                        if (picked && picked.kind !== 'linked_gif') await changeReaction({ operation: 'add', reaction: picked });
                    })}><DesignIcon name="react" size={14} /></button>
            </div> : null}
        </div>
    );
}

/** Acknowledgment from the submitting host; an adopted thread can survive a failed Side Chat handoff. */
export type DesignCommentSubmissionResult = Readonly<{ accepted: boolean; threadId?: string }>;

/** A thread anchored to its pin (or, on a phone, the bottom sheet's body), or the composer of a new one on a layer. */
export function DesignCommentPopover(props: {
    thread: DesignCommentThread | null;
    where: string;
    placement: 'anchored' | 'sheet';
    style: React.CSSProperties;
    canAskAgent: boolean;
    expressionHost?: DesignCommentExpressionHost;
    onDraftChange?: () => void;
    onReply: (draft: DesignCommentInput) => Promise<DesignCommentSubmissionResult | undefined>;
    onAskAgent: (draft: DesignCommentInput) => Promise<DesignCommentSubmissionResult | undefined>;
    /** Resolve the thread; offered only for an existing thread when the host can close it. */
    onResolve?: () => void;
    /** Hide, show or delete one preview-link comment; offered on link threads the owner moderates. */
    onModerate?: (messageId: string, change: DesignCommentModeration) => void;
    onClose: () => void;
}) {
    const discussionDemand = useContext(DesignDiscussionDemand);
    const openThread = discussionDemand?.openThread;
    const threadId = props.thread?.id;
    useEffect(() => {
        return threadId ? openThread?.(threadId) : undefined;
    }, [threadId, openThread]);
    const [draft, setDraft] = useState('');
    const [pendingExpressions, setPendingExpressions] = useState<readonly DesignCommentExpression[]>([]);
    const composer = useRef<HTMLInputElement | null>(null);
    const pickerRequest = useRef<AbortController | null>(null);
    useEffect(() => () => pickerRequest.current?.abort(), [threadId]);
    const [pickerFailed, setPickerFailed] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    useEffect(() => { props.onDraftChange?.(); }, [draft, pendingExpressions, props.onDraftChange]);
    const hasContent = Boolean(draft.trim() || pendingExpressions.length > 0);
    const send = async (ask: boolean) => {
        if (submitting) return;
        const text = draft.trim();
        if (!text && pendingExpressions.length === 0 && (!ask || !threadId)) return;
        const payload: DesignCommentInput = pendingExpressions.length > 0
            ? { text: draft, expressions: pendingExpressions }
            : draft;
        setSubmitting(true);
        try {
            const result = await (ask ? props.onAskAgent(payload) : props.onReply(payload));
            if (result?.accepted || result?.threadId) {
                setDraft('');
                setPendingExpressions([]);
            }
        } catch {
            // The host presents submission failures; a rejected callback also keeps the draft.
        } finally {
            setSubmitting(false);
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
        const from = composer.current?.selectionStart ?? draft.length;
        const to = composer.current?.selectionEnd ?? from;
        const picked = await pickExpression();
        if (!picked) return;
        if (picked.kind === 'unicode') {
            setDraft(current => current.slice(0, from) + picked.emoji + current.slice(to));
            composer.current?.focus();
        } else {
            setPendingExpressions(current => [...current, picked]);
        }
    };
    const changeReaction = discussionDemand?.changeReaction;
    const reactionDiscussionId = props.thread?.source === 'link' ? props.thread.reactionDiscussionId : threadId;
    return (
        <div className={props.placement === 'sheet' ? 'dce-thread sheet' : 'dce-flt dce-thread'} role={props.placement === 'sheet' ? 'group' : 'dialog'} aria-label={`Comments on ${props.where}`} style={props.style}>
            <div className="th">
                <span className="where"><DesignIcon name="frame" size={12} />{props.where}</span>
                <span className="sp" />
                {props.onResolve ? <button type="button" className="dce-ib" aria-label="Resolve" title="Resolve" onClick={props.onResolve}><DesignIcon name="check" /></button> : null}
                {props.placement === 'sheet' ? null : <button type="button" className="dce-ib" aria-label="Close" onClick={props.onClose}><DesignIcon name="x" /></button>}
            </div>
            <div className="msgs">
                {props.thread?.messages.map((message) => (
                    <div key={message.id} className={`msg${message.hidden ? ' hid' : ''}`}>
                        <span className={`dce-av sm${message.author.agent ? ' agent' : ''}`} style={message.author.agent ? undefined : { background: message.author.color }}>
                            {message.author.agent ? <DesignIcon name="sparkle" size={11} /> : message.author.initials}
                        </span>
                        <div className="body">
                            <div className="who"><b>{message.author.name}</b>{message.author.relation ? <span className="rel">{message.author.relation}</span> : null}
                                {message.hidden ? <span className="rel">Hidden from guests</span> : null}<span className="tm">{message.at}</span>
                                {props.onModerate && message.hidden !== undefined ? <span className="mod">
                                    <button type="button" className="dce-ib" aria-label={message.hidden ? 'Show to guests' : 'Hide from guests'} title={message.hidden ? 'Show to guests' : 'Hide from guests'}
                                        aria-pressed={message.hidden} onClick={() => props.onModerate?.(message.id, message.hidden ? 'show' : 'hide')}><DesignIcon name="eye" size={13} /></button>
                                    <button type="button" className="dce-ib" aria-label="Delete comment" title="Delete comment" onClick={() => props.onModerate?.(message.id, 'delete')}><DesignIcon name="trash" size={13} /></button>
                                </span> : null}</div>
                            {message.email ? <div className="em">{message.email}</div> : null}
                            <p>{message.parts ? message.parts.map((part, index) => (
                                <DesignCommentPartView key={index} part={part} expressionHost={props.expressionHost} />
                            )) : message.text}</p>
                            <DesignCommentReactions reactions={message.reactions ?? []} expressionHost={props.expressionHost}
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
            </div>
            {pendingExpressions.length > 0 ? (
                <div className="dce-expr-tray" role="list" aria-label="Attached expressions">
                    {pendingExpressions.map((expr, index) => (
                        <button
                            key={index}
                            type="button"
                            className="dce-expr-chip"
                            disabled={submitting}
                            onClick={() => setPendingExpressions((current) => current.filter((_, i) => i !== index))}
                        >
                            {expr.label} ×
                        </button>
                    ))}
                </div>
            ) : null}
            {pickerFailed ? <div role="status">Expressions are unavailable. Try again.</div> : null}
            {!props.thread?.resolved ? <div className="compose">
                <input ref={composer} className="dce-prompt" value={draft} disabled={submitting} autoFocus={!props.thread} placeholder={props.thread ? 'Reply or @mention' : 'Add a comment'}
                    onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') send(false); if (event.key === 'Escape') props.onClose(); }} />
                {canAttachExpression ? (
                    <button type="button" className="dce-ib" disabled={submitting} aria-label="Add expression" title="Add expression" onClick={openPicker}>
                        <DesignIcon name="sparkle" size={14} />
                    </button>
                ) : null}
                {props.canAskAgent ? <button type="button" className="dce-btn ghost sm" disabled={submitting || (!threadId && !hasContent)} onClick={() => send(true)}><DesignIcon name="sparkle" size={14} />Ask agent</button> : null}
                <button type="button" className="send" aria-label="Send" disabled={submitting || !hasContent} onClick={() => send(false)}><DesignIcon name="arrowUp" size={15} /></button>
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
    /** "Ari's Codex": the agent under the person it acts for. */
    proposer: string;
    frameId: string;
    frameTitle: string;
    source: string;
    baseRevision: number;
    currentRevision: number;
    operations: readonly DesignLayerEditV1[];
    changes: readonly DesignProposalChange[];
    why?: string;
}>;

export function DesignProposalBanner(props: { proposal: DesignProposalReviewItem; mode: 'side' | 'slider'; onMode: (mode: 'side' | 'slider') => void; onClose: () => void }) {
    const { proposal } = props;
    return (
        <div className="dce-propbar" role="region" aria-label="Proposal">
            <span className="dce-av agent lg"><DesignIcon name="sparkle" size={14} /></span>
            <div className="x">
                <b>{proposal.proposer} proposes a change to {proposal.frameTitle}</b>
                <span>{proposal.source} · based on revision {proposal.baseRevision} · {proposal.changes.length === 1 ? '1 change' : `${proposal.changes.length} changes`}</span>
            </div>
            <div className="dce-seg" role="tablist" aria-label="Compare">
                <button type="button" role="tab" aria-selected={props.mode === 'side'} className={props.mode === 'side' ? 'on' : ''} onClick={() => props.onMode('side')}><DesignIcon name="sidebar" size={14} />Side by side</button>
                <button type="button" role="tab" aria-selected={props.mode === 'slider'} className={props.mode === 'slider' ? 'on' : ''} onClick={() => props.onMode('slider')}><DesignIcon name="mix" size={14} />Slider</button>
            </div>
            <button type="button" className="dce-ib" aria-label="Close review" onClick={props.onClose}><DesignIcon name="x" /></button>
        </div>
    );
}

/** The proposed frame: the scene reducer applied to a copy, with each changed layer outlined and numbered. */
export function designProposedFrame(work: DesignWorkV1, proposal: DesignProposalReviewItem): DesignWorkV1 | null {
    const frame = work.frames[proposal.frameId];
    if (!frame) return null;
    return editDesignWorkLayers(work, proposal.frameId, proposal.operations, frame.frameRevision + 1).work;
}

export function DesignProposalReview(props: {
    work: DesignWorkV1;
    proposal: DesignProposalReviewItem;
    mode: 'side' | 'slider';
    modeId: string | null;
    canDecide: boolean;
    onDecide: (decision: 'accept' | 'decline') => void;
    onRequestTweak?: () => void;
}) {
    const { proposal } = props;
    const { after, refusal } = useMemo(() => {
        try {
            return { after: designProposedFrame(props.work, proposal), refusal: undefined };
        } catch (error) {
            // Preview the edit owner's result; proposal decisions still go through the Action owner.
            return { after: null, refusal: isPluginError(error) ? error.data : undefined };
        }
    }, [props.work, proposal]);
    const stale = proposal.baseRevision !== proposal.currentRevision;
    const [split, setSplit] = useState(50);
    const [selectedChange, setSelectedChange] = useState<number>();
    const sliderRef = useRef<HTMLDivElement>(null);
    const { start, cancel } = useDesignPointerDrag();
    useLayoutEffect(() => {
        if (props.mode !== 'slider' || !after) cancel();
    }, [after, cancel, props.mode]);
    const height = 480;
    const viewport = props.work.viewports.find((candidate) => candidate.id === props.work.frames[proposal.frameId]?.viewportId) ?? props.work.viewports[0];
    const width = viewport ? Math.round(height * (viewport.width / viewport.height)) : 236;
    const drag = (event: React.PointerEvent) => {
        const box = sliderRef.current?.getBoundingClientRect();
        if (!box) return;
        const move = (clientX: number) => setSplit(Math.max(0, Math.min(100, ((clientX - box.left) / box.width) * 100)));
        move(event.clientX);
        start(event.pointerId, (moveEvent) => move(moveEvent.clientX), () => {});
    };
    // Each change is numbered on the After frame, matching the change list beside it.
    const marks = useMemo(() => proposal.changes.flatMap((change, index) =>
        selectedChange === undefined || selectedChange === index ? [{ nodeId: change.nodeId, label: String(index + 1) }] : []
    ), [proposal.changes, selectedChange]);
    const frameBox = (work: DesignWorkV1, label: React.ReactNode, marked: boolean) => (
        <figure className="dce-propfig" style={{ width }}>
            <figcaption>{label}</figcaption>
            <div className="dce-propframe" style={{ width, height }}>
                <DesignFramePreview work={work} frameId={proposal.frameId} modeId={props.modeId} height={height} {...(marked ? { marks } : {})} />
            </div>
        </figure>
    );
    return (
        <div className="dce-propview">
            <div className="dce-propbody">
                {props.mode === 'side' ? (
                    <div className="dce-propside">
                        {frameBox(props.work, <><b>Before</b> · revision {proposal.baseRevision}</>, false)}
                        {after ? frameBox(after, <><b>After</b> · proposal</>, true) : null}
                    </div>
                ) : (
                    <figure className="dce-propfig" style={{ width }}>
                        <figcaption><span>Before · revision {proposal.baseRevision}</span>{after ? <span>After · proposal</span> : null}</figcaption>
                        <div ref={sliderRef} className={after ? 'dce-propframe slider' : 'dce-propframe'} style={{ width, height }} onPointerDown={after ? drag : undefined}>
                            <DesignFramePreview work={props.work} frameId={proposal.frameId} modeId={props.modeId} height={height} />
                            {after ? <div className="after" style={{ clipPath: `inset(0 0 0 ${split}%)` }}><DesignFramePreview work={after} frameId={proposal.frameId} modeId={props.modeId} height={height} marks={marks} markFloor={split / 100} /></div> : null}
                            {after ? <div className="rule" style={{ left: `${split}%` }}><span className="knob" role="slider" aria-label="Compare before and after" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(split)} tabIndex={0}
                                onKeyDown={(event) => { if (event.key === 'ArrowLeft') setSplit((value) => Math.max(0, value - 5)); if (event.key === 'ArrowRight') setSplit((value) => Math.min(100, value + 5)); }}><DesignIcon name="chevUD" size={13} /></span></div> : null}
                        </div>
                    </figure>
                )}
                <aside className="dce-propchanges">
                    {!after ? <p className="dce-none" role="alert">{readableDesignMessage(refusal?.message)
                        ?? 'The proposal preview is unavailable.'}</p> : null}
                    <div className="h">{proposal.changes.length === 1 ? '1 change' : `${proposal.changes.length} changes`}</div>
                    {proposal.changes.map((change, index) => (
                        <button key={`${change.nodeId}-${index}`} type="button" className="chg"
                            aria-pressed={selectedChange === index} onClick={() => setSelectedChange(index)}>
                            <span className="num">{index + 1}</span><span><b>{change.label}</b><em>{change.detail}</em></span>
                        </button>
                    ))}
                    {proposal.why ? <p className="why"><b>Why</b> · {proposal.why}</p> : null}
                </aside>
            </div>
            <footer className="dce-propfoot">
                {stale
                    ? <span className="st warn"><DesignIcon name="alert" size={14} />Based on revision {proposal.baseRevision} · the work is now at {proposal.currentRevision}</span>
                    : <span className="st"><DesignIcon name="check" size={14} />Based on revision {proposal.baseRevision} · current</span>}
                <span className="sp" />
                {props.canDecide ? (
                    <>
                        <button type="button" className="dce-btn ghost" onClick={() => props.onDecide('decline')}>Reject</button>
                        {props.onRequestTweak ? <button type="button" className="dce-btn secondary" onClick={props.onRequestTweak}>{stale ? `Ask ${proposal.proposer} to update it` : 'Request tweak'}</button> : null}
                        {stale ? null : <button type="button" className="dce-btn primary" disabled={refusal?.code === 'design_layer_locked' || refusal?.code === 'design_invalid_edit'} onClick={() => props.onDecide('accept')}><DesignIcon name="check" size={14} />Accept</button>}
                    </>
                ) : <span className="dce-none">Only people who can edit this work decide proposals.</span>}
            </footer>
        </div>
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
.dce-av.sm{width:22px;height:22px;border-radius:11px;font-size:9px;flex:none;display:grid;place-items:center;color:#fff;box-shadow:none}
.dce-av.sm.agent{color:var(--dce-text);box-shadow:inset 0 0 0 1px var(--dce-border)}
.dce-av.lg{width:28px;height:28px;border-radius:14px;flex:none;display:grid;place-items:center}
.dce-cms{display:flex;flex-direction:column;overflow-y:auto;min-height:0}
.dce-cm{display:flex;gap:10px;padding:10px 8px;border-radius:8px;text-align:left;width:100%}
.dce-cm + .dce-cm{border-top:1px solid var(--dce-divider);border-radius:0}
.dce-cm:hover{background:var(--dce-row-sel)}
.dce-cm .n{width:20px;height:20px;border-radius:10px;flex:none;display:grid;place-items:center;background:var(--dce-text);color:var(--dce-base);font-size:var(--dce-micro-size);font-weight:var(--dce-semi);margin-top:1px}
.dce-cm .x{flex:1;min-width:0;display:flex;flex-direction:column}
.dce-cm .h{display:flex;align-items:center;gap:6px}
.dce-cm .h b{font-size:var(--dce-body-size);font-weight:var(--dce-semi)}
.dce-cm .h .tm{margin-left:auto;color:var(--dce-text3);font-size:var(--dce-meta-size)}
.dce-cm .p{margin-top:4px;font-size:var(--dce-body-size);line-height:var(--dce-body-line)}
.dce-cm .f{margin-top:4px;font-size:var(--dce-meta-size);color:var(--dce-text3)}
.dce-cm .f i{font-style:normal;margin:0 4px}
.dce-cm .h .rel,.dce-thread .who .rel{font-size:var(--dce-micro-size);color:var(--dce-text2);padding:0 6px;border-radius:4px;background:var(--dce-field);white-space:nowrap}
.dce-cm .n.dot{background:none;box-shadow:inset 0 0 0 1px var(--dce-border)}
.dce-cm.hid .p,.dce-thread .msg.hid p{color:var(--dce-text3)}
.dce-cmh{padding:14px 8px 6px;font-size:var(--dce-meta-size);color:var(--dce-text3)}
.dce-thread .who .mod{display:inline-flex;gap:2px;opacity:0}
.dce-thread .msg:hover .mod,.dce-thread .msg:focus-within .mod{opacity:1}
.dce-touch .dce-thread .who .mod{opacity:1}
.dce-thread .who .mod .dce-ib{width:24px;height:24px}
.dce-thread .em{font-size:var(--dce-meta-size);color:var(--dce-text3)}
.dce-pin{position:absolute;padding:3px;border-radius:14px 14px 14px 3px;background:var(--dce-base);box-shadow:0 0 0 1px color-mix(in srgb,var(--dce-text) 12%,transparent),0 3px 10px rgba(0,0,0,.16);display:grid;pointer-events:auto;cursor:pointer;transform:translate(-30%,-80%)}
.dce-pin span{width:20px;height:20px;border-radius:10px;display:grid;place-items:center;font-size:8px;font-weight:var(--dce-semi);color:#fff}
.dce-pin.on{box-shadow:0 0 0 2px var(--dce-sel),0 3px 10px rgba(0,0,0,.16)}
.dce-thread{width:380px;border-radius:16px;display:flex;flex-direction:column;overflow:hidden}
.dce-thread.sheet{width:auto;flex:1;min-height:0;border-radius:0;margin:0 -16px}
.dce-sheet.fit .dce-thread.sheet{flex:0 1 auto}
.dce-thread.sheet .msgs{max-height:none;flex:1}
.dce-thread .th{display:flex;align-items:center;gap:6px;padding:8px 8px 4px 14px}
.dce-thread .th .sp{flex:1}
.dce-thread .where{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 8px;border-radius:6px;background:var(--dce-field);font-size:var(--dce-meta-size);color:var(--dce-text)}
.dce-thread .where svg{color:var(--dce-text3)}
.dce-thread .msgs{display:flex;flex-direction:column;gap:14px;padding:8px 16px 12px;max-height:320px;overflow-y:auto}
.dce-thread .msg{display:flex;gap:10px}
.dce-thread .who{display:flex;align-items:center;gap:6px}
.dce-thread .who b{font-size:var(--dce-label-size);font-weight:var(--dce-semi)}
.dce-thread .who .tm{margin-left:auto;font-size:var(--dce-meta-size);color:var(--dce-text3);font-variant-numeric:tabular-nums}
.dce-thread .body{flex:1;min-width:0}
.dce-thread p{margin:2px 0 0;font-size:var(--dce-label-size);line-height:var(--dce-label-line)}
.dce-thread .reactions{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px;font-size:var(--dce-meta-size)}
.dce-thread .reactions>span,.dce-thread .reactions button{padding:1px 6px;border:0;border-radius:12px;background:var(--dce-field);font:inherit;color:inherit}
.dce-thread .reactions .mine{box-shadow:inset 0 0 0 1px var(--dce-accent)}
.dce-thread .reactions button.react{display:inline-grid;place-items:center;padding:1px 4px;background:transparent;color:var(--dce-text3)}
.dce-thread .reactions button.react:hover,.dce-thread .reactions button.react:focus-visible{background:var(--dce-field)}
.dce-thread .compose{display:flex;align-items:center;gap:6px;margin:0 10px 10px;padding:4px 4px 4px 0;border-radius:12px;box-shadow:inset 0 0 0 1px var(--dce-border)}
.dce-thread .compose .dce-prompt{border:0;background:none}
.dce-thread .send{width:28px;height:28px;border-radius:14px;display:grid;place-items:center;background:var(--dce-text);color:var(--dce-base);flex:none}
.dce-thread .send:disabled{background:var(--dce-field);color:var(--dce-text3)}
.dce-propbar{display:flex;align-items:center;gap:12px;height:60px;padding:0 16px;border-bottom:1px solid var(--dce-divider);flex:none;background:var(--dce-base)}
.dce-propbar .x{flex:1;min-width:0;display:flex;flex-direction:column}
.dce-propbar .x b{font-size:var(--dce-label-size);line-height:var(--dce-label-line);font-weight:var(--dce-semi)}
.dce-propbar .x span{font-size:var(--dce-meta-size);color:var(--dce-text2)}
.dce-propbar .dce-seg button{padding:0 10px;font-size:var(--dce-body-size);white-space:nowrap}
.dce-propview{flex:1;min-width:0;display:flex;flex-direction:column;background:var(--dce-canvas)}
.dce-propbody{flex:1;min-height:0;display:flex;justify-content:center;gap:40px;padding:24px;overflow:auto}
.dce-propside{display:flex;gap:40px}
.dce-propfig{margin:0;display:flex;flex-direction:column;gap:8px}
.dce-propfig figcaption{display:flex;justify-content:space-between;gap:12px;font-size:var(--dce-meta-size);color:var(--dce-text2)}
.dce-propfig figcaption b{color:var(--dce-text);font-weight:var(--dce-semi)}
.dce-propfig:not(:has(.slider)) figcaption{justify-content:center}
.dce-propframe{position:relative;border-radius:14px;overflow:hidden;box-shadow:0 0 0 1px color-mix(in srgb,var(--dce-text) 9%,transparent),0 2px 8px rgba(0,0,0,.06)}
.dce-propframe .dpc-preview{position:absolute;inset:0}
.dce-propframe.slider{cursor:ew-resize;touch-action:none}
.dce-propframe .after{position:absolute;inset:0}
.dce-propframe .rule{position:absolute;top:-8px;bottom:-8px;width:2px;margin-left:-1px;background:var(--dce-base);box-shadow:0 0 0 .5px color-mix(in srgb,var(--dce-text) 30%,transparent)}
.dce-propframe .knob{position:absolute;top:44%;left:50%;width:30px;height:30px;margin-left:-15px;border-radius:15px;display:grid;place-items:center;background:var(--dce-base);color:var(--dce-text);box-shadow:0 0 0 1px color-mix(in srgb,var(--dce-text) 14%,transparent),0 1px 4px rgba(0,0,0,.3);transform:rotate(90deg)}
.dpc-mark{position:absolute;pointer-events:none;border-radius:4px;box-shadow:0 0 0 2px var(--dce-sel)}
.dpc-mark b{position:absolute;left:-9px;top:-9px;width:18px;height:18px;border-radius:9px;display:grid;place-items:center;background:var(--dce-sel);color:var(--dce-on-accent,#fff);font-size:var(--dce-micro-size);font-weight:var(--dce-semi)}
.dce-propchanges{width:280px;flex:none;display:flex;flex-direction:column;padding-top:28px}
.dce-propchanges .h{font-size:var(--dce-body-size);color:var(--dce-text2);padding-bottom:8px;border-bottom:1px solid var(--dce-divider)}
.dce-propchanges .chg{display:flex;gap:10px;width:100%;padding:10px 0;color:inherit;font:inherit;text-align:start;background:none;border:0;border-bottom:1px solid var(--dce-divider);cursor:pointer}
.dce-propchanges .chg[aria-pressed=true]{background:var(--dce-row-sel)}
.dce-propchanges .num{width:18px;height:18px;border-radius:9px;flex:none;display:grid;place-items:center;background:var(--dce-sel);color:#fff;font-size:var(--dce-micro-size);font-weight:var(--dce-semi);margin-top:1px}
.dce-propchanges .chg > span:last-child{display:flex;flex-direction:column}
.dce-propchanges .chg b{font-size:var(--dce-label-size);font-weight:var(--dce-medium)}
.dce-propchanges .chg em{font-style:normal;font-size:var(--dce-body-size);color:var(--dce-text2)}
.dce-propchanges .why{margin:10px 0 0;font-size:var(--dce-body-size);color:var(--dce-text2)}
.dce-propchanges .why b{color:var(--dce-text);font-weight:var(--dce-semi)}
.dce-propfoot{display:flex;align-items:center;gap:8px;height:56px;padding:0 12px 0 16px;border-top:1px solid var(--dce-divider);background:var(--dce-base);flex:none}
.dce-propfoot .sp{flex:1}
.dce-propfoot .st{display:inline-flex;align-items:center;gap:6px;font-size:var(--dce-body-size);color:var(--dce-text2)}
.dce-propfoot .st.warn{color:var(--happier-plugin-color-attention,#C77700)}
.dce-propchip{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border-radius:14px;font-size:var(--dce-body-size);font-weight:var(--dce-medium);background:color-mix(in srgb,var(--happier-plugin-color-attention,#C77700) 12%,transparent);color:var(--dce-text)}
.dce-propchip i{width:7px;height:7px;border-radius:4px;background:var(--happier-plugin-color-attention,#C77700)}
.dce-frozen{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border-radius:13px;background:var(--dce-field);font-size:var(--dce-meta-size);color:var(--dce-text2)}
`;
