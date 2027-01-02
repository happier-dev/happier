/// <reference lib="dom" />

import { mountPublicShareAlbum, type PublicShareAlbumView } from './publicShareAlbum';
import type { ArtifactReviewAnchorsV1, ArtifactReviewLayerV1, ArtifactReviewPinV1 } from '@happier-dev/plugin-sdk/ui';
import { DISCUSSION_QUICK_REACTIONS, PublicShareReviewEmailV1Schema, type MessageReactionV1, type PublicShareReviewOpenV1 } from '@happier-dev/protocol/sharing/public-viewer';
import { openPublicShareReactorList, readReactionGlyph, reactorVerificationBadge } from './publicShareReactorList';
import type { PublicShareGuestComment, PublicShareGuestCommentReaction, PublicShareGuestReactionChange, PublicShareGuestReactor, PublicShareReviewClient, PublicShareReviewFailure, PublicShareReviewPage, PublicShareReviewPin } from './publicShareReviewClient';

const GUEST_NAME_KEY = 'happier.publicShare.guestName';
export const PUBLIC_SHARE_UNAVAILABLE_COPY = 'This link is no longer available.';
type PanelFailure = Exclude<PublicShareReviewFailure, 'consent_required'>;
const FAILURE_COPY: Readonly<Record<PanelFailure, string>> = {
    comment_missing: 'That comment is no longer available.',
    comments_disabled: 'The owner turned off new comments on this link.',
    rate_limited: 'Too many requests. Wait a moment.',
    unavailable: PUBLIC_SHARE_UNAVAILABLE_COPY,
    network_error: 'Happier could not be reached.',
    invalid: 'That did not work.',
};

function modeLine(review: PublicShareReviewOpenV1): string {
    if (review.commentMode === 'view_only') return 'Comments are view only on this link.';
    return review.commentVisibility === 'everyone'
        ? 'Comments are open. Everyone with the link sees every comment.'
        : 'Comments are open. You see your own comments and the owner’s replies.';
}

function modeLabel(review: PublicShareReviewOpenV1): string {
    if (review.commentMode === 'view_only') return 'View only';
    return review.commentVisibility === 'everyone' ? 'Everyone’s' : 'Yours + replies';
}

function ago(createdAt: number, now: number): string {
    const minutes = Math.floor((now - createdAt) / 60_000);
    if (minutes < 1) return 'now';
    if (minutes < 60) return `${minutes}m`;
    if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h`;
    if (minutes < 60 * 24 * 7) return `${Math.floor(minutes / (60 * 24))}d`;
    return new Date(createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

type Storage_ = Pick<Storage, 'getItem' | 'setItem'>;
type PickedPin = Readonly<{ pin: PublicShareReviewPin; label: string }>;
type DraftText = Readonly<{ text: string }>;
type WithdrawnDraftKind = 'edit' | 'reply';

export type PublicShareReviewDraft = Readonly<{
    text: string;
    name: string;
    email: string;
    picked: readonly PickedPin[];
    editing: string | null;
    editDrafts: ReadonlyMap<string, DraftText>;
    replying: string | null;
    replyDrafts: ReadonlyMap<string, DraftText>;
    withdrawnDrafts: readonly Readonly<{ kind: WithdrawnDraftKind; text: string }>[];
    nextBeforeSeq: number | null;
    visibleDraftTargets: ReadonlyMap<string, string | undefined>;
}>;

/**
 * The guest review panel on a public link: the comments this guest may read, and (when the owner keeps comments
 * open) a composer that posts under a self-chosen name. It returns the review layer the per-kind viewer draws pins
 * from. The client owns requests and keys; this module owns presentation only.
 */
export function mountPublicShareReviewPanel(panel: HTMLElement, input: Readonly<{
    client: PublicShareReviewClient; review: PublicShareReviewOpenV1; encrypted: boolean; storage: Storage_ | null; signal: AbortSignal;
    draft?: PublicShareReviewDraft;
    onConsentRequired?: (draft: Promise<PublicShareReviewDraft>) => void;
    /** What a set of photos was sent with. */
    asked?: Readonly<{ reviewQuestion?: string; sharerName?: string }>;
}>): ArtifactReviewLayerV1 {
    const document = panel.ownerDocument;
    const { client, signal } = input;
    const openedOff = input.review.commentMode === 'off';
    let review: PublicShareReviewOpenV1 | null = openedOff || input.draft ? null : input.review;
    let comments: readonly PublicShareGuestComment[] = [];
    let nextBeforeSeq: number | null = null;
    let loaded = openedOff;
    /** Home has answered with these rows; until then the list is unknown, not empty. */
    let listRead = false;
    let resume = input.draft;
    let anchors: ArtifactReviewAnchorsV1 | null = null;
    let selected: string | null = null;
    let picked: readonly PickedPin[] = [];
    let rootDraftChanged = false;
    let editing = input.draft?.editing ?? null;
    const editDrafts = new Map(input.draft?.editDrafts);
    let replying = input.draft?.replying ?? null;
    const replyDrafts = new Map(input.draft?.replyDrafts);
    let deleting: string | null = null;
    let reacting: string | null = null;
    let writing: Promise<boolean> | null = null;
    let refreshing: Promise<void> | null = null;
    let notice: string | { earlierPage: string } | null = openedOff ? FAILURE_COPY.comments_disabled : null;
    let newestReadFailure: PanelFailure | null = null;
    const pinListeners = new Set<(pins: readonly ArtifactReviewPinV1[]) => void>();
    const albumSelectionListeners = new Set<(pins: readonly PublicShareReviewPin[]) => void>();
    let listRenderAbort: AbortController | null = null;
    let photos: PublicShareAlbumView | null = null;
    const disposePanel = () => {
        listRenderAbort?.abort();
        listRenderAbort = null;
        pinListeners.clear();
        albumSelectionListeners.clear();
    };
    if (signal.aborted) disposePanel();
    else signal.addEventListener('abort', disposePanel, { once: true });
    const on = <K extends keyof HTMLElementEventMap>(
        target: HTMLElement,
        type: K,
        listener: (event: HTMLElementEventMap[K]) => void,
        listenerSignal: AbortSignal = signal,
    ) => target.addEventListener(type, listener, { signal: listenerSignal });
    const onList = <K extends keyof HTMLElementEventMap>(target: HTMLElement, type: K, listener: (event: HTMLElementEventMap[K]) => void) =>
        on(target, type, listener, listRenderAbort?.signal ?? signal);
    const element = <K extends keyof HTMLElementTagNameMap>(tag: K, attributes: Record<string, string> = {}, text?: string) => {
        const node = document.createElement(tag);
        for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
        if (text !== undefined) node.textContent = text;
        return node;
    };
    const button = (label: string, action: () => void, attributes: Record<string, string> = {}, listenerSignal: AbortSignal = signal) => {
        const node = element('button', { type: 'button', ...attributes }, label);
        on(node, 'click', event => { event.stopPropagation(); action(); }, listenerSignal);
        return node;
    };
    const listButton = (label: string, action: () => void, attributes: Record<string, string> = {}) =>
        button(label, action, attributes, listRenderAbort?.signal ?? signal);
    const writeButton = (...args: Parameters<typeof listButton>) => {
        const node = listButton(...args);
        node.disabled = writing !== null;
        return node;
    };

    panel.setAttribute('data-public-share-comments', '');
    panel.setAttribute('aria-label', 'Comments');
    const head = element('div', { 'data-comments-head': '' });
    const title = element('h2', {}, 'Comments');
    const count = element('em');
    const setCollapsed = (collapsed: boolean) => {
        panel.toggleAttribute('data-collapsed', collapsed);
        toggle.textContent = collapsed ? 'Show' : 'Hide';
        toggle.setAttribute('aria-expanded', String(!collapsed));
    };
    const toggle = button('Hide', () => setCollapsed(!panel.hasAttribute('data-collapsed')), { 'data-comments-toggle': '', 'aria-expanded': 'true' });
    // Phones show the short mode label in the sheet head instead of the mode line.
    const shortMode = element('span', { 'data-comments-mode-short': '', 'aria-hidden': 'true' });
    head.append(title, count, shortMode, toggle);
    const mode = element('p', { 'data-comments-mode': '' });
    const list = element('div', { 'data-comments-list': '', role: 'list' });
    const status = element('p', { 'data-comments-status': '', role: 'status' });
    const statusText = element('span');
    const retry = button('Try again', () => { void refresh(); });
    status.append(statusText);
    // Takes the list's place while its comments are unread. The line under the composer stays for actions.
    const listStatus = element('p', { 'data-comments-status': '', role: 'status' });
    const listStatusText = element('span');
    listStatus.append(listStatusText);
    const footer = element('div', { 'data-comments-footer': '' });
    const withdrawnDrafts = element('div', { 'aria-live': 'polite' });
    const composerSlot = element('div');
    footer.append(withdrawnDrafts, composerSlot);

    // The composer stays mounted across list renders so a draft is never lost.
    const composer = element('form', { 'data-comments-composer': '' });
    const context = element('div', { 'data-comments-context': '' });
    context.hidden = true;
    const contextText = element('span');
    context.append(contextText, button('Remove pin', () => { setPicked([]); render(); }, { 'aria-label': 'Remove pin', 'data-icon': 'close' }));
    const text = element('textarea', { rows: '2', 'aria-label': 'Comment', placeholder: 'Add a comment…' });
    const who = element('div', { 'data-comments-who': '' });
    const nameField = element('label');
    const nameInput = element('input', { type: 'text', autocomplete: 'name', required: '', maxlength: '80' });
    nameField.append(element('span', {}, 'Name'), nameInput);
    who.append(nameField);
    const emailInput = element('input', { type: 'email', autocomplete: 'email', placeholder: 'Visible to the owner',
        'aria-description': 'Optional. Only the owner of this link sees it.' });
    const emailField = element('label');
    const emailLabel = element('span', {}, 'Email ');
    emailLabel.append(element('small', {}, 'Optional'));
    emailField.append(emailLabel, emailInput);
    who.append(emailField);
    const meta = element('div', { 'data-comments-meta': '' });
    const badge = element('span', { 'data-guest-badge': '' }, 'Guest (unverified)');
    const encryption = element('span', { 'data-comments-encryption': '' }, 'Encrypted · only people with this link can read it');
    const post = element('button', { type: 'submit', 'data-primary': '' }, 'Post');
    meta.append(badge, encryption, post);
    composer.append(context, text, who, meta);
    if (input.draft) {
        text.value = input.draft.text;
        nameInput.value = input.draft.name;
        emailInput.value = input.draft.email;
    } else {
        try { nameInput.value = input.storage?.getItem(GUEST_NAME_KEY) ?? ''; } catch { /* Storage may be blocked. */ }
    }
    on(text, 'input', () => {
        rootDraftChanged = true;
        updatePost();
    });
    on(nameInput, 'input', updatePost);
    on(emailInput, 'input', () => emailInput.setCustomValidity(''));
    on(composer, 'submit', event => { event.preventDefault(); void submit(); });
    panel.replaceChildren(head, mode, list, footer, status);

    function guestName(): string {
        return nameInput.value.trim();
    }
    function rememberName() {
        try { input.storage?.setItem(GUEST_NAME_KEY, guestName()); } catch { /* Storage may be blocked. */ }
    }
    function showPostedComment(comment: PublicShareGuestComment) {
        if (!comments.some(row => row.id === comment.id)) comments = [comment, ...comments];
    }
    function updatePost() {
        post.disabled = writing !== null || !text.value.trim() || !guestName();
    }
    function canPost() {
        return review?.commentMode === 'open' && client.readable;
    }
    function threads() {
        const ids = new Set(comments.map(comment => comment.id));
        const roots: PublicShareGuestComment[] = [];
        const children = new Map<string, PublicShareGuestComment[]>();
        for (const comment of [...comments].sort((left, right) => left.createdAt - right.createdAt)) {
            // Own visibility and pagination can omit a parent. Never fetch beyond the admitted rows.
            if (comment.replyTo === null || !ids.has(comment.replyTo)) roots.push(comment);
            else {
                const siblings = children.get(comment.replyTo);
                if (siblings) siblings.push(comment);
                else children.set(comment.replyTo, [comment]);
            }
        }
        return roots.map((root, index) => {
            const replies: PublicShareGuestComment[] = [];
            const pending = [...(children.get(root.id) ?? [])].reverse();
            while (pending.length > 0) {
                const reply = pending.pop()!;
                replies.push(reply);
                const nested = children.get(reply.id) ?? [];
                for (let index = nested.length - 1; index >= 0; index -= 1) pending.push(nested[index]!);
            }
            return { root, number: index + 1, replies };
        });
    }
    function setPicked(next: typeof picked) {
        if (picked.length === 0 && next.length === 0) return;
        picked = next;
        const pins = picked.map(entry => entry.pin);
        for (const listener of albumSelectionListeners) listener(pins);
    }
    function publishPins(all = threads()) {
        const pins = all.flatMap(({ root, number }) => (root.opened?.pins ?? []).map(anchor =>
            ({ id: root.id, label: String(number), anchor, selected: root.id === selected })));
        for (const listener of pinListeners) listener(pins);
    }
    function closeReactorList() {
        panel.querySelector<HTMLDialogElement>('[data-reactor-list]')?.close();
    }
    function snapshotDraft(): PublicShareReviewDraft {
        return {
            text: text.value, name: nameInput.value, email: emailInput.value, picked: resume?.picked ?? picked,
            editing, editDrafts: new Map(editDrafts), replying, replyDrafts: new Map(replyDrafts),
            nextBeforeSeq: resume ? resume.nextBeforeSeq : nextBeforeSeq,
            visibleDraftTargets: resume?.visibleDraftTargets ?? new Map(comments
                .filter(({ id }) => editing === id || replying === id || editDrafts.has(id) || replyDrafts.has(id))
                .map(comment => [comment.id, comment.opened?.text])),
            withdrawnDrafts: Array.from(withdrawnDrafts.querySelectorAll('textarea'), area => ({
                kind: area.dataset.commentDraft === 'withdrawn-edit' ? 'edit' : 'reply',
                text: area.value,
            })),
        };
    }
    function fail(failure: PublicShareReviewFailure, read?: 'newest' | 'earlier') {
        if (failure === 'consent_required') {
            if (signal.aborted) return;
            // Paging can challenge an already admitted write. Show consent now and transfer the
            // draft after that write has reconciled it. A write's own challenge must not await itself.
            const pendingWrite = read === 'earlier' ? writing : null;
            input.onConsentRequired?.(pendingWrite ? pendingWrite.then(snapshotDraft, snapshotDraft) : Promise.resolve(snapshotDraft()));
            return;
        }
        const reviewEnded = failure === 'comments_disabled' || failure === 'unavailable';
        if (read === 'newest' && !reviewEnded) {
            newestReadFailure = failure;
            return;
        }
        const copy = FAILURE_COPY[failure];
        notice = read === 'earlier' && !reviewEnded ? { earlierPage: copy } : copy;
        if (!reviewEnded) return;
        newestReadFailure = null;
        closeReactorList();
        if (failure === 'comments_disabled') resume ??= snapshotDraft();
        review = null;
        comments = [];
        listRead = false;
        nextBeforeSeq = null;
        selected = null;
        setPicked([]);
        if (failure === 'unavailable') {
            resume = undefined;
            editing = null;
            editDrafts.clear();
            if (replying !== null) discardReply(replying);
            replyDrafts.clear();
            withdrawnDrafts.replaceChildren();
        }
        deleting = null;
        reacting = null;
    }
    async function failWrite(failure: PublicShareReviewFailure, draftTarget?: string) {
        if (failure !== 'comment_missing' && failure !== 'comments_disabled' && failure !== 'unavailable') {
            fail(failure);
            return;
        }
        let draftRecovered = false;
        if (failure === 'comment_missing' && draftTarget !== undefined) {
            const target = comments.find(comment => comment.id === draftTarget);
            comments = comments.filter(comment => comment.id !== draftTarget);
            const editRecovered = keepWithdrawnEdit(draftTarget, target?.opened?.text);
            const replyRecovered = keepWithdrawnReply(draftTarget);
            draftRecovered = editRecovered || replyRecovered;
        }
        if (signal.aborted) return;
        // The write refusal also covers view-only review and individual missing comments. Its read supersedes any pending refresh.
        let lastReview = review;
        refreshing = null;
        review = null;
        const first = await client.list();
        if (signal.aborted) return;
        const keepRestrictions = (page: PublicShareReviewPage) => {
            review = lastReview;
            applyReviewRestrictions(page);
            lastReview = review;
            review = null;
        };
        if (first.ok && failure === 'comment_missing' && lastReview?.commentVisibility === first.value.review.commentVisibility) {
            keepRestrictions(first.value);
        }
        const result = first.ok && failure === 'comment_missing'
            ? await readLoadedRange(first.value, lastReview, comments, () => !signal.aborted,
                beforeSeq => client.list(beforeSeq), page => {
                    keepRestrictions(page);
                    return client.list();
                }, true)
            : first;
        if (!result || signal.aborted) return;
        if (result.ok) {
            acceptNewest(result.value, lastReview);
            if (!draftRecovered) notice = FAILURE_COPY[failure];
        } else {
            loaded = true;
            if (result.failure === 'consent_required') {
                fail(result.failure);
            } else if (failure === 'unavailable' && result.failure !== 'comments_disabled') {
                fail(failure);
            } else {
                // Restore the admitted rows without reviving reads started before the refused write.
                review = lastReview && {
                    ...lastReview,
                    commentMode: failure === 'comments_disabled' ? 'view_only' : lastReview.commentMode,
                };
                if (failure === 'comments_disabled') notice = FAILURE_COPY[failure];
                fail(result.failure, 'newest');
            }
        }
    }
    async function act(work: () => Promise<boolean>, refreshAfterSuccess = false) {
        if (writing) return;
        const readWasPending = refreshing !== null;
        const commentsBeforeWrite = comments;
        notice = null;
        writing = work();
        try {
            render();
            if (await writing && (refreshAfterSuccess || readWasPending || refreshing)) void refresh(true, commentsBeforeWrite);
        } finally {
            writing = null;
            if (!signal.aborted) render();
        }
    }
    async function submit() {
        if (!canPost() || writing || !text.value.trim() || !guestName()) return;
        const email = emailField.hidden ? '' : emailInput.value.trim();
        if (email && !PublicShareReviewEmailV1Schema.safeParse({ t: 'plain', v: email }).success) {
            emailInput.setCustomValidity('Enter a valid email address or leave it empty.');
            emailInput.reportValidity();
            return;
        }
        rememberName();
        const submittedText = text.value;
        const submittedPins = picked;
        rootDraftChanged = false;
        await act(async () => {
            const result = await client.post({ text: submittedText.trim(), name: guestName(), email, pins: submittedPins.map(entry => entry.pin) });
            if (!result.ok) { await failWrite(result.failure); return false; }
            showPostedComment(result.value);
            selected = result.value.id;
            const draftPins = resume?.picked ?? picked;
            const samePins = draftPins.length === submittedPins.length && draftPins.every(({ pin }, index) => {
                const submitted = submittedPins[index]!.pin;
                return pin.frameId === submitted.frameId && pin.nodeId === submitted.nodeId
                    && pin.x === submitted.x && pin.y === submitted.y;
            });
            if (!rootDraftChanged && samePins) {
                text.value = '';
                if (resume) resume = { ...resume, text: '', picked: [] };
                setPicked([]);
            }
            return true;
        }, true);
    }
    function guestReactionChange(reaction: MessageReactionV1, existing?: PublicShareGuestCommentReaction): PublicShareGuestReactionChange | null {
        if (existing?.mine && existing.viewerToken) return { operation: 'remove', equalityToken: existing.viewerToken };
        return client.canAddReaction && reaction.kind === 'unicode' ? { operation: 'add', reaction } : null;
    }
    function toggleReaction(comment: PublicShareGuestComment, change: PublicShareGuestReactionChange) {
        if (!canPost() || writing) return;
        reacting = null;
        void act(async () => {
            const result = await client.react(comment.id, change);
            if (!result.ok) { await failWrite(result.failure, comment.id); return false; }
            const previouslyVisible = comments;
            comments = comments.map(entry => entry.id === comment.id ? { ...entry, reactions: result.value } : entry);
            reconcileReactorList(previouslyVisible);
            return true;
        });
    }
    /** The names signed on admitted comments, indexed once for the pills and dialog in this render. */
    function indexReactorNames(source = comments) {
        let ownerName: string | undefined;
        const guestNames = new Map<string, string>();
        for (const comment of source) {
            if (!comment.opened) continue;
            if (comment.author === 'owner') ownerName ??= comment.opened.name;
            if (comment.guestActorId && !guestNames.has(comment.guestActorId)) {
                guestNames.set(comment.guestActorId, comment.opened.name);
            }
        }
        return function reactorName(person: PublicShareGuestReactor): string {
            if (person.mine) return 'You';
            if (person.author === 'account') return 'Signed-in person';
            return person.author === 'owner' ? ownerName ?? 'Owner' : guestNames.get(person.actorId) ?? 'Guest';
        };
    }
    type ReactorName = ReturnType<typeof indexReactorNames>;
    function showReactors(comment: PublicShareGuestComment, anchor: Element, reactorName: ReactorName, key?: string) {
        openPublicShareReactorList(panel, { anchor, targetId: comment.id, reactions: comment.reactions, selected: key, nameOf: reactorName, signal,
            ...(canPost() && !writing ? { remove: (reaction: PublicShareGuestCommentReaction) => {
                if (reaction.viewerToken) toggleReaction(comment, { operation: 'remove', equalityToken: reaction.viewerToken });
            } } : {}) });
    }
    /** A pill toggles an available guest reaction or opens its reactor list. */
    function reactionPills(comment: PublicShareGuestComment, reactorName: ReactorName): HTMLElement | null {
        if (comment.reactions.length === 0) return null;
        const pills = element('div', { 'data-comment-reactions': '' });
        for (const pill of comment.reactions) {
            const change = canPost() ? guestReactionChange(pill.reaction, pill) : null;
            const pillButton = change ? writeButton : listButton;
            const description = pill.people.map(person => {
                const name = reactorName(person);
                const badge = reactorVerificationBadge(person);
                return badge ? `${name} — ${badge}` : name;
            }).join(', ');
            const node = pillButton(readReactionGlyph(pill.reaction), () => {
                if (change) toggleReaction(comment, change);
                else showReactors(comment, node, reactorName, pill.key);
            }, {
                'data-reaction-pill': pill.key,
                ...(description ? { title: description, 'aria-description': description } : {}),
                ...(change ? { 'aria-pressed': String(pill.mine) } : { 'aria-haspopup': 'dialog' }),
            });
            if (pill.count > 1) node.append(element('em', {}, String(pill.count)));
            onList(node, 'contextmenu', event => { event.preventDefault(); showReactors(comment, node, reactorName, pill.key); });
            pills.append(node);
        }
        return pills;
    }
    function closeReacting(comment: PublicShareGuestComment) {
        reacting = null;
        render();
        list.querySelector<HTMLElement>(`[data-comment-react="${CSS.escape(comment.id)}"]`)?.focus();
    }
    /** React, and while it is open the six quick reactions in place of the comment's other actions. */
    function reactControls(comment: PublicShareGuestComment): readonly HTMLElement[] {
        const open = reacting === comment.id;
        const react = writeButton('', () => {
            if (open) { closeReacting(comment); return; }
            reacting = comment.id;
            render();
            list.querySelector<HTMLElement>('[data-reaction-add]')?.focus();
        }, { 'data-comment-react': comment.id, 'aria-label': 'React', 'aria-expanded': String(open) });
        if (!open) return [react];
        const bar = element('span', { 'data-comment-quick': '', role: 'group', 'aria-label': 'Reactions' });
        for (const emoji of DISCUSSION_QUICK_REACTIONS) {
            const mine = comment.reactions.find(pill => pill.mine && pill.reaction.kind === 'unicode' && pill.reaction.emoji === emoji);
            const change = guestReactionChange({ kind: 'unicode', emoji }, mine);
            const choice = writeButton(emoji, () => { if (change) toggleReaction(comment, change); }, {
                'data-reaction-add': emoji, 'aria-label': `React with ${emoji}`, 'aria-pressed': String(mine !== undefined),
            });
            if (!change) choice.disabled = true;
            bar.append(choice);
        }
        onList(bar, 'keydown', event => {
            if (event.key !== 'Escape') return;
            event.stopPropagation();
            closeReacting(comment);
        });
        return [react, bar];
    }
    // Keep an opened reply's contents through list-only redraws such as pin selection.
    const renderedRichBodies = new WeakMap<NonNullable<PublicShareGuestComment['opened']>, HTMLParagraphElement>();
    function commentBody(opened: PublicShareGuestComment['opened']): HTMLParagraphElement {
        if (!opened?.parts) return element('p', {}, opened?.text ?? 'This comment can’t be opened with this link.');
        const existing = renderedRichBodies.get(opened);
        if (existing) return existing;
        const body = element('p');
        renderedRichBodies.set(opened, body);
        for (const part of opened.parts) {
            if (typeof part === 'string') {
                body.append(part);
                continue;
            }
            const fallback = document.createTextNode(part.fallback);
            body.append(fallback);
            void part.readImage(signal).then(src => {
                if (!src || signal.aborted) return;
                const image = part.itemType === 'emoji'
                    ? element('img', { 'data-comment-emoji': '', alt: part.label })
                    : element('img', { 'data-comment-sticker': '', alt: part.label, width: '72', height: '72' });
                image.addEventListener('error', () => image.replaceWith(fallback), { once: true, signal });
                fallback.replaceWith(image);
                image.src = src;
            });
        }
        return body;
    }

    function focusDraft(kind: 'edit' | 'reply') {
        const area = list.querySelector<HTMLTextAreaElement>(`[data-comment-draft="${kind}"]`);
        area?.focus();
        area?.nextElementSibling?.scrollIntoView?.({ block: 'nearest' });
    }

    function line(comment: PublicShareGuestComment, root: boolean, now: number, reactorName: ReactorName): HTMLElement {
        const node = element('div', { 'data-comment': '' });
        const top = element('div', { 'data-comment-head': '' });
        top.append(element('b', {}, comment.opened?.name ?? 'Unreadable comment'));
        if (comment.author === 'guest') top.append(element('span', { 'data-guest-badge': '' }, 'Guest (unverified)'));
        if (comment.author === 'owner') top.append(element('span', { 'data-comment-role': 'owner' }, 'Owner'));
        if (!root && comment.mine) top.append(element('span', { 'data-guest-badge': '' }, 'You'));
        top.append(element('time', { datetime: new Date(comment.createdAt).toISOString() }, ago(comment.createdAt, now)));
        node.append(top);
        const editDraft = editDrafts.get(comment.id);
        if (editing === comment.id) {
            const area = element('textarea', { rows: '2', 'data-comment-draft': 'edit', 'aria-label': 'Edit comment' });
            area.value = editDraft?.text ?? comment.opened?.text ?? '';
            area.readOnly = !canPost();
            if (!area.readOnly) onList(area, 'input', () => { editDrafts.set(comment.id, { text: area.value }); });
            const row = element('div', { 'data-comment-actions': '' });
            if (canPost()) row.append(writeButton('Save', () => {
                const next = area.value.trim();
                if (!next) return;
                const submittedEdit = editDrafts.get(comment.id);
                void act(async () => {
                    const result = await client.edit(comment, next);
                    if (!result.ok) { await failWrite(result.failure, comment.id); return false; }
                    comments = comments.map(entry => entry.id === comment.id ? result.value : entry);
                    if (editDrafts.get(comment.id) === submittedEdit) discardEdit(comment.id);
                    return true;
                });
            }, { 'data-primary': '' }));
            row.append(listButton('Cancel', () => { discardEdit(comment.id); render(); }));
            node.append(area, row);
            return node;
        }
        node.append(commentBody(comment.opened));
        const firstPin = comment.opened?.pins[0];
        if (root && firstPin) {
            const photos = anchors?.album?.filter(photo => comment.opened!.pins.some(pin => pin.frameId === photo.frameId));
            const where = photos?.length ? photos.map(photo => photo.title).join(', ') : anchors?.describe(firstPin);
            node.append(element('p', { 'data-comment-where': '' }, where ?? (anchors ? 'On an earlier version' : '')));
        }
        const reactions = reactionPills(comment, reactorName);
        if (reactions) node.append(reactions);
        if (deleting === comment.id) {
            const row = element('div', { 'data-comment-actions': '' });
            row.append(element('span', {}, 'Delete this comment?'));
            if (canPost()) row.append(writeButton('Delete', () => {
                void act(async () => {
                    const result = await client.remove(comment.id);
                    if (!result.ok) { await failWrite(result.failure, comment.id); return false; }
                    comments = comments.filter(entry => entry.id !== comment.id);
                    keepWithdrawnEdit(comment.id, comment.opened?.text);
                    keepWithdrawnReply(comment.id);
                    deleting = null;
                    return true;
                });
            }, { 'data-danger': '' }));
            row.append(writeButton('Cancel', () => { deleting = null; render(); }));
            node.append(row);
        } else if (canPost()) {
            const row = element('div', { 'data-comment-actions': '' });
            row.append(...reactControls(comment));
            node.append(row);
            if (reacting === comment.id) return node;
            if (comment.reactions.length > 0) {
                const people = listButton('Reactions', () => showReactors(comment, people, reactorName), { 'aria-haspopup': 'dialog' });
                row.append(people);
            }
            if (root || replyDrafts.has(comment.id)) row.append(listButton('Reply', () => {
                if (replying !== comment.id) {
                    replying = comment.id;
                    render();
                }
                focusDraft('reply');
            }));
            if (comment.mine && comment.opened) {
                row.append(listButton('Edit', () => {
                    editing = comment.id;
                    render();
                    focusDraft('edit');
                }),
                    writeButton('Delete', () => { deleting = comment.id; render(); }));
            }
        }
        if (!root) renderReply(comment, node);
        return node;
    }
    function renderReply(comment: PublicShareGuestComment, target: HTMLElement) {
        if (replying !== comment.id) return;
        const area = element('textarea', { rows: '2', 'data-comment-draft': 'reply', 'aria-label': 'Reply', placeholder: 'Reply…' });
        area.value = replyDrafts.get(comment.id)?.text ?? '';
        area.readOnly = !canPost();
        if (!area.readOnly) onList(area, 'input', () => { replyDrafts.set(comment.id, { text: area.value }); });
        const row = element('div', { 'data-comment-actions': '' });
        if (canPost()) row.append(writeButton('Reply', () => {
            const reply = area.value.trim();
            if (!reply || !guestName()) { if (!guestName()) { notice = 'Add your name below to reply.'; render(); } return; }
            rememberName();
            const submittedReply = replyDrafts.get(comment.id);
            void act(async () => {
                const result = await client.post({ text: reply, name: guestName(), replyTo: comment.id });
                if (!result.ok) { await failWrite(result.failure, comment.id); return false; }
                showPostedComment(result.value);
                if (replyDrafts.get(comment.id) === submittedReply) {
                    replyDrafts.delete(comment.id);
                    if (replying === comment.id) replying = null;
                }
                return true;
            }, true);
        }, { 'data-primary': '' }));
        row.append(listButton('Cancel', () => { discardReply(comment.id); render(); }));
        target.append(area, row);
    }
    function discardEdit(id: string) {
        editDrafts.delete(id);
        if (editing === id) editing = null;
    }
    function discardReply(id: string) {
        replyDrafts.delete(id);
        client.discardPostDraft(id);
        if (replying === id) replying = null;
    }
    function keepWithdrawnEdit(id: string, publishedText: string | undefined): boolean {
        const saved = editDrafts.get(id)?.text;
        const hadFocus = editing === id && list.contains(document.activeElement)
            && document.activeElement?.matches('[data-comment-draft="edit"]');
        discardEdit(id);
        return saved !== publishedText && showWithdrawnDraft('edit', saved, hadFocus);
    }
    function keepWithdrawnReply(id: string): boolean {
        const saved = replyDrafts.get(id)?.text;
        const hadFocus = replying === id && list.contains(document.activeElement)
            && document.activeElement?.matches('[data-comment-draft="reply"]');
        discardReply(id);
        return showWithdrawnDraft('reply', saved, hadFocus);
    }
    function showWithdrawnDraft(kind: WithdrawnDraftKind, saved: string | undefined, hadFocus?: boolean): boolean {
        if (!saved?.trim()) return false;
        const recovery = element('div');
        const area = element('textarea', {
            rows: '2', 'data-comment-draft': `withdrawn-${kind}`, 'aria-label': kind === 'edit' ? 'Edit comment' : 'Reply', readonly: '',
        });
        area.value = saved;
        const actions = element('div', { 'data-comment-actions': '' });
        const copy = button('Copy', () => {
            void (async () => {
                try {
                    await navigator.clipboard.writeText(saved);
                    copy.textContent = 'Copied';
                } catch {
                    // Without clipboard access, leave the text selected for the browser's own copy.
                    area.focus();
                    area.select();
                }
            })();
        });
        const discard = element('button', { type: 'button' }, 'Discard');
        discard.addEventListener('click', () => recovery.remove(), { once: true, signal });
        actions.append(copy, discard);
        recovery.append(element('p', { 'data-comments-note': '' }, FAILURE_COPY.comment_missing), area, actions);
        withdrawnDrafts.append(recovery);
        if (hadFocus) area.focus();
        return true;
    }
    function reconcileMissingDrafts(
        previousPage: readonly PublicShareGuestComment[],
        coverage: 'all' | 'previously-visible' | 'narrowed-audience',
        resumedTargets?: PublicShareReviewDraft['visibleDraftTargets'],
    ) {
        const admitted = new Set(comments.map(comment => comment.id));
        // After narrowing, only known other-guest rows lose draft eligibility on a
        // partial read. Our comments and owner answers may be admitted on an earlier page.
        const excluded = coverage === 'all' ? null : new Set(previousPage
            .filter(comment => coverage === 'previously-visible' || (!comment.mine && comment.author === 'guest'))
            .map(comment => comment.id));
        const isMissing = (id: string) => !admitted.has(id) && (!excluded || excluded.has(id) || resumedTargets?.has(id));
        for (const id of editDrafts.keys()) {
            if (isMissing(id)) keepWithdrawnEdit(id,
                previousPage.find(comment => comment.id === id)?.opened?.text ?? resumedTargets?.get(id));
        }
        if (editing !== null && isMissing(editing)) discardEdit(editing);
        for (const id of replyDrafts.keys()) {
            if (isMissing(id)) keepWithdrawnReply(id);
        }
        if (replying !== null && isMissing(replying)) discardReply(replying);
    }
    function render() {
        if (signal.aborted) return;
        const activeDraft = editing || replying ? list.querySelector<HTMLTextAreaElement>('textarea:focus') : null;
        listRenderAbort?.abort();
        listRenderAbort = new AbortController();
        const now = Date.now();
        const all = threads();
        count.textContent = listRead ? String(all.length) : '';
        mode.textContent = review ? modeLine(review) : '';
        shortMode.textContent = review ? modeLabel(review) : '';
        list.setAttribute('aria-busy', String(!loaded));
        const reactorName = indexReactorNames();
        list.replaceChildren(...(!loaded && all.length === 0 ? [element('p', { 'data-comments-empty': '' }, 'Loading comments…')]
            : all.length === 0 ? !listRead ? [] : [element('p', { 'data-comments-empty': '' }, canPost() ? 'No comments yet. Add the first one.' : 'No comments yet.')]
            : all.map(({ root, number, replies }) => {
                const item = element('div', { role: 'listitem', 'data-comment-thread': root.id, tabindex: '0' });
                if (root.id === selected) item.setAttribute('aria-current', 'true');
                const marker = element('span', { 'data-comment-number': '', 'aria-hidden': 'true' }, String(number));
                const body = line(root, true, now, reactorName);
                body.querySelector('[data-comment-head]')?.prepend(marker);
                item.append(body);
                for (const reply of replies) {
                    const nested = line(reply, false, now, reactorName);
                    nested.setAttribute('data-comment-reply', '');
                    item.append(nested);
                }
                renderReply(root, item);
                onList(item, 'click', () => select(root, item));
                onList(item, 'keydown', event => { if (event.key === 'Enter' && event.target === item) select(root, item); });
                return item;
            })));
        if (activeDraft) {
            const field = [...list.querySelectorAll('textarea')]
                .find(area => area.getAttribute('aria-label') === activeDraft.getAttribute('aria-label'));
            if (field) {
                field.focus({ preventScroll: true });
                field.setSelectionRange(activeDraft.selectionStart, activeDraft.selectionEnd, activeDraft.selectionDirection);
            }
        }
        withdrawnDrafts.hidden = review === null;
        if (nextBeforeSeq !== null) list.append(listButton('Load earlier comments', () => { void loadEarlier(nextBeforeSeq!); }, { 'data-comments-more': '' }));
        if (!client.readable) composerSlot.replaceChildren(element('p', { 'data-comments-note': '' }, 'Comments on this link can’t be opened with this key.'));
        else if (review?.commentMode === 'open') {
            if (composer.parentNode !== composerSlot) composerSlot.replaceChildren(composer);
            const firstPick = picked[0];
            context.hidden = !firstPick;
            contextText.textContent = firstPick ? (firstPick.label.startsWith('On ') ? firstPick.label : `Pinned to ${firstPick.label}`) : '';
            emailField.hidden = review.email.mode === 'hidden';
            if (emailField.hidden) emailInput.setCustomValidity('');
            encryption.hidden = !input.encrypted;
        } else if (review) composerSlot.replaceChildren(element('p', { 'data-comments-note': '' }, `${modeLine(review)} Ask the owner if you want to add one.`));
        else composerSlot.replaceChildren();
        // In a set of photos the ticks say which ones are meant.
        anchors?.setPickingEnabled?.(canPost() && !photos);
        photos?.setTicking(canPost());
        const copy = typeof notice === 'string' ? notice : notice?.earlierPage;
        const retryHint = copy === FAILURE_COPY.network_error || copy === FAILURE_COPY.invalid || copy === FAILURE_COPY.rate_limited;
        const readCopy = newestReadFailure && FAILURE_COPY[newestReadFailure];
        const separate = !listRead && review !== null;
        const actionCopy = copy && (separate || copy !== readCopy) ? copy + (retryHint ? ' Try again.' : '') : '';
        const readText = readCopy ? `${readCopy} ` : '';
        const together = [actionCopy, readText].filter(Boolean).join(' ');
        listStatusText.textContent = listRead ? '' : separate ? readText : together;
        statusText.textContent = listRead ? together : separate ? actionCopy : '';
        status.hidden = !statusText.textContent;
        if (listStatusText.textContent && !listStatus.parentNode) list.before(listStatus);
        else if (!listStatusText.textContent && listStatus.parentNode) listStatus.remove();
        const readStatus = listRead ? status : listStatus;
        if (newestReadFailure && retry.parentNode !== readStatus) readStatus.append(retry);
        else if (!newestReadFailure && retry.parentNode) retry.remove();
        updatePost();
        publishPins(all);
    }
    function select(comment: PublicShareGuestComment, thread: Element | undefined, anchor = comment.opened?.pins[0]) {
        if (anchor) anchors?.reveal(anchor);
        if (selected === comment.id) return;
        list.querySelector('[data-comment-thread][aria-current=true]')?.removeAttribute('aria-current');
        selected = comment.id;
        thread?.setAttribute('aria-current', 'true');
        publishPins();
    }
    async function loadEarlier(beforeSeq: number) {
        const reviewAtRequest = review;
        const result = await client.list(beforeSeq);
        if (signal.aborted || review !== reviewAtRequest || beforeSeq !== nextBeforeSeq) return;
        if (!result.ok) fail(result.failure, 'earlier');
        else {
            if (typeof notice === 'object') notice = null;
            if (!sameReviewPolicy(reviewAtRequest, result.value.review)) {
                applyReviewRestrictions(result.value);
                // Start from the first page Home admits under the changed policy.
                await refresh(true);
                return;
            }
            // Paging extends the rows and cursor. Only the newest page replaces the review policy.
            const known = new Set(comments.map(comment => comment.id));
            const previousPage = comments;
            comments = [...comments, ...result.value.comments.filter(comment => !known.has(comment.id))];
            reconcileReactorList(previousPage);
            nextBeforeSeq = result.value.nextBeforeSeq;
            if (nextBeforeSeq === null) reconcileMissingDrafts(previousPage, 'all');
        }
        render();
    }

    function sameReviewPolicy(previous: PublicShareReviewOpenV1 | null, incoming: PublicShareReviewOpenV1) {
        return previous?.commentVisibility === incoming.commentVisibility
            && previous.commentMode === incoming.commentMode
            && previous.email.mode === incoming.email.mode;
    }

    function applyReviewRestrictions(page: PublicShareReviewPage) {
        const previous = review;
        if (!previous) return;
        // A later read can fail. Apply the narrower write permission as soon as Home returns it.
        const commentMode = previous.commentMode === 'open' && page.review.commentMode === 'view_only'
            ? page.review.commentMode : previous.commentMode;
        if (commentMode !== previous.commentMode) {
            review = { ...previous, commentMode };
            closeReactorList();
        }
        if (previous.commentVisibility !== 'everyone' || page.review.commentVisibility !== 'own_and_replies') {
            if (review !== previous) render();
            return;
        }
        // Home admits each row in this response. Of the cached rows, only our own are known to stay visible.
        const admitted = new Map(comments.filter(comment => comment.mine).map(comment => [comment.id, comment]));
        for (const comment of page.comments) admitted.set(comment.id, comment);
        const previouslyVisible = comments;
        comments = [...admitted.values()];
        review = { ...page.review, commentMode };
        nextBeforeSeq = page.nextBeforeSeq;
        if (!admitted.has(selected ?? '')) selected = null;
        if (!admitted.has(deleting ?? '')) deleting = null;
        if (!admitted.has(reacting ?? '')) reacting = null;
        closeReactorList();
        reconcileMissingDrafts(previouslyVisible, 'narrowed-audience');
        render();
    }

    function reconcileReactorList(previouslyVisible: readonly PublicShareGuestComment[], policyChanged = false) {
        const rosterTarget = panel.querySelector<HTMLDialogElement>('[data-reactor-list]')?.dataset.reactorList;
        if (rosterTarget === undefined) return;
        const before = previouslyVisible.find(comment => comment.id === rosterTarget)?.reactions;
        const after = comments.find(comment => comment.id === rosterTarget)?.reactions;
        if (policyChanged || JSON.stringify(before) !== JSON.stringify(after)) {
            closeReactorList();
        } else if (after) {
            const previousName = indexReactorNames(previouslyVisible);
            const currentName = indexReactorNames();
            if (after.some(reaction => reaction.people.some(person => previousName(person) !== currentName(person)))) {
                closeReactorList();
            }
        }
    }

    function acceptNewest(
        newest: PublicShareReviewPage & { coversLoadedRange?: boolean },
        previous: PublicShareReviewOpenV1 | null,
    ) {
        const previouslyVisible = comments;
        comments = newest.comments;
        loaded = true;
        listRead = true;
        const visibilityChanged = previous?.commentVisibility !== newest.review.commentVisibility;
        reconcileReactorList(previouslyVisible, visibilityChanged || previous?.commentMode !== newest.review.commentMode);
        nextBeforeSeq = newest.nextBeforeSeq;
        if (nextBeforeSeq === null) {
            reconcileMissingDrafts(previouslyVisible, 'all', resume?.visibleDraftTargets);
        } else if (newest.coversLoadedRange) {
            reconcileMissingDrafts(previouslyVisible, 'previously-visible', resume?.visibleDraftTargets);
        } else if (previous?.commentVisibility === 'everyone' && newest.review.commentVisibility === 'own_and_replies') {
            reconcileMissingDrafts(previouslyVisible, 'narrowed-audience');
        }
        if (visibilityChanged || nextBeforeSeq === null) {
            if (!comments.some(comment => comment.id === selected)) selected = null;
        }
        review = newest.review;
        if (previous === null && resume) setPicked(resume.picked);
        resume = undefined;
        if (typeof notice === 'object' || notice === FAILURE_COPY.comment_missing || notice === FAILURE_COPY.unavailable
            || (notice === FAILURE_COPY.comments_disabled && newest.review.commentMode === 'open')) notice = null;
        newestReadFailure = null;
    }

    /** Read the newest page on opening, or refresh through the loaded range. */
    function refresh(replacePending = false, overlappingRows = comments) {
        const pending = refreshing;
        if (signal.aborted || (!replacePending && pending)) return;
        async function readPage(beforeSeq?: number) {
            const result = await client.list(beforeSeq);
            // Let the write settle before deciding whether this read is still current.
            if (writing) await Promise.allSettled([writing]);
            return result;
        }
        async function read(): Promise<void> {
            let previous = review;
            const isCurrent = () => !signal.aborted && !writing && review === previous && refreshing === current;
            const restart = (page: PublicShareReviewPage) => {
                applyReviewRestrictions(page);
                previous = review;
                return readPage();
            };
            const first = await readPage();
            if (!isCurrent()) return;
            if (first.ok && previous?.commentVisibility === first.value.review.commentVisibility) {
                applyReviewRestrictions(first.value);
                previous = review;
            }
            const result = first.ok ? await readLoadedRange(first.value, previous, overlappingRows, isCurrent, readPage, restart) : first;
            if (!result || !isCurrent()) return;
            if (!result.ok) {
                loaded = true;
                fail(result.failure, 'newest');
            } else {
                acceptNewest(result.value, previous);
            }
            render();
        }
        // Start the opening read immediately. Later refreshes wait for the pending read and write.
        const result = loaded || pending || writing ? Promise.allSettled([pending, writing]).then(() => {
            if (!signal.aborted && !writing && refreshing === current) return read();
        }) : read();
        const current = result.finally(() => {
            if (refreshing === current) refreshing = null;
        });
        refreshing = current;
        return current;
    }

    async function readLoadedRange(
        newest: PublicShareReviewPage,
        previous: PublicShareReviewOpenV1 | null,
        overlappingRows: readonly PublicShareGuestComment[],
        isCurrent: () => boolean,
        readPage: PublicShareReviewClient['list'],
        restart: (page: PublicShareReviewPage) => ReturnType<typeof client.list>,
        reconcileRefusedTarget = false,
    ) {
        const newestIds = new Set(newest.comments.map(comment => comment.id));
        let cursor = newest.nextBeforeSeq;
        const resumeEarlier = resume && [...resume.visibleDraftTargets.keys()].some(id => !newestIds.has(id)) ? resume : undefined;
        // After Off, re-read the previously loaded range under the newly admitted policy.
        const resumedRange = previous === null ? resume : resumeEarlier;
        const joinsEarlier = reconcileRefusedTarget
            ? cursor !== null && overlappingRows.some(comment => !newestIds.has(comment.id))
            : overlappingRows.some(comment => newestIds.has(comment.id))
                || (replying !== null && cursor !== null && overlappingRows.some(comment => comment.id === replying));
        if ((previous && previous.commentVisibility !== newest.review.commentVisibility)
            || (!resumedRange && (!previous || !loaded || !joinsEarlier))) {
            return { ok: true as const, value: newest };
        }

        const admitted = [...newest.comments];
        // Home orders by sequence. Re-read through the previous cursor, taking the entire last page Home admits.
        const through = resumedRange ? resumedRange.nextBeforeSeq : nextBeforeSeq;
        while (cursor !== null && (through === null || cursor > through)) {
            const earlier = await readPage(cursor);
            if (!isCurrent()) return null;
            if (!earlier.ok) return earlier;
            if (!sameReviewPolicy(newest.review, earlier.value.review)) return restart(earlier.value);
            admitted.push(...earlier.value.comments);
            cursor = earlier.value.nextBeforeSeq;
        }
        return { ok: true as const, value: { ...newest, comments: admitted, nextBeforeSeq: cursor, coversLoadedRange: true } };
    }
    for (const draft of input.draft?.withdrawnDrafts ?? []) showWithdrawnDraft(draft.kind, draft.text);
    render();
    if (!openedOff) void refresh();
    document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'hidden') void refresh(); }, { signal });

    const pick = (pin: PublicShareReviewPin, label: string) => {
        if (!canPost()) return;
        setPicked([{ pin, label }]);
        setCollapsed(false);
        render();
        text.focus();
    };
    const toggleAlbumPhoto = (frameId: string) => {
        const album = anchors?.album;
        if (!canPost() || !album?.some(photo => photo.frameId === frameId)) return;
        const selectedFrames = new Set(picked.map(entry => entry.pin.frameId));
        if (!selectedFrames.delete(frameId)) selectedFrames.add(frameId);
        setPicked(album.filter(photo => selectedFrames.has(photo.frameId)).map(photo => ({
            pin: { frameId: photo.frameId, nodeId: photo.nodeId, x: 0.5, y: 0.5 }, label: photo.title,
        })));
        setCollapsed(false);
        render();
    };
    const layer: ArtifactReviewLayerV1 = {
        connect(next) {
            anchors = next;
            if (next.album && !photos) {
                photos = mountPublicShareAlbum(panel, next.album, layer, next.reveal, signal);
                text.placeholder = input.asked?.reviewQuestion ? 'Your answer' : 'Write something about them';
                text.setAttribute('aria-label', 'Your answer');
                post.textContent = input.asked?.sharerName ? `Send to ${input.asked.sharerName}` : 'Send';
            }
            render();
        },
        observePins(listener) {
            pinListeners.add(listener);
            publishPins();
            return () => { pinListeners.delete(listener); };
        },
        selectPin(id, anchor) {
            const comment = comments.find(entry => entry.id === id);
            if (!comment) return;
            setCollapsed(false);
            const thread = Array.from(list.children).find(item => item.getAttribute('data-comment-thread') === id);
            select(comment, thread, anchor);
            thread?.scrollIntoView({ block: 'nearest' });
        },
        ...(client.readable ? {
            pick,
            toggleAlbumPhoto,
            observeAlbumSelection(listener) {
                albumSelectionListeners.add(listener);
                listener(picked.map(entry => entry.pin));
                return () => { albumSelectionListeners.delete(listener); };
            },
        } : {}),
    };
    return layer;
}
