import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';

import { buildDiscussionAccountMentionPayload } from './discussionComposerDocument';

import * as React from 'react';
import { buildComposerAttachmentDedupeKeyV1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import type { DiscussionCommentItemModeV1 } from '@happier-dev/protocol/discussions/artifactCommentRecipientsV1';
import type {
    DiscussionDraftRecipientV2, SessionDraftAddressV2} from '@happier-dev/protocol/drafts/sessionDraftsV2';
import type { JsonValue as StrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { canonicalSessionDraftAddressV2, DiscussionDraftDocumentV2Schema, type DiscussionDraftDocumentV2, type DiscussionDraftSubmittedContentV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import type { DocPassageRefV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationV1';
import type { DiscussionMessageContentV1 } from '@happier-dev/protocol/discussions/content';
import type { DiscussionParticipantRefV1 } from '@happier-dev/protocol/discussions/references';
import type { DiscussionInitialParticipantV1 } from '@happier-dev/protocol/discussions/participants';
import type { DiscussionReplyTargetV1 } from '@happier-dev/protocol/discussions/replyTargets';

import { serverAccountScopeKeySuffix, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { useNewSessionDraftAutoPersist } from '@/components/sessions/new/hooks/useNewSessionDraftAutoPersist';
import { whenSyncRuntimeReady } from '@/sync/sync';
import { fireAndForget } from '@/utils/system/fireAndForget';
import {
    captureSessionDraftCurrentness,
    clearSessionDraftCurrentnessLocal,
    clearObservedDiscussionDraft,
    DISCUSSION_DRAFT_COMPOSER_FIELDS as COMPOSER_FIELD_IDS,
    DISCUSSION_DRAFT_COMPOSER_TEXT_FIELDS as COMPOSER_TEXT_FIELD_IDS,
    discussionSubmittedDraftFields,
    releaseDiscussionDraftSubmission,
    flushSessionDraft,
    flushSessionDraftLocally,
    saveSessionDraftsForSend,
    getSessionComposerDraftSnapshot,
    getSessionDraftSnapshot,
    materializeExactSessionDraft,
    purgeSessionDraftPresentation,
    reloadSessionDraftFromLocalPersistence,
    subscribeSessionDraft,
    writeDiscussionGuestPassOn,
    writeDiscussionSessionDraft,
    writeSessionDraftLocalSupplement,
    type DiscussionSessionDraftPatch,
    type SessionDiscussionDraftMutationAttempt,
    type SessionDiscussionDraftMutationAttemptInput,
    type SessionDraftConflict,
    type SessionDraftStatus,
} from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import type { DiscussionDraftSubmission } from '@/sync/ops/discussions/discussionRepository';

import {
    prepareDiscussionContentForPassage,
    prepareDiscussionContentForRecipients,
    projectDiscussionEntryParts,
    buildDiscussionContent,
    resolveDiscussionCreationTitle,
    includeMentionedDiscussionParticipants,
} from './discussionComposerDocument';

import { parseComposerStructuredInputMentionsForText } from '@/sync/domains/input/draftValues/sessionDraftValueTypes';
import { reconcileStructuredInputMentionsWithText, type ComposerStructuredInputMention } from '@/components/sessions/agentInput/structuredInputMentions';
import { sameStrictJsonValue, StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import type { DiscussionGuestPassOnDraft } from './discussionGuestReply';
import type { DiscussionComposerValue } from './DiscussionComposer';
import { readDiscussionMessagePartsV1 } from '@happier-dev/protocol/discussions/content';

export type DiscussionDraftAddress = Extract<
    SessionDraftAddressV2,
    { kind: 'discussion' | 'newDiscussion' }
>;

export function offerGuestPassOn(scope: ServerAccountScope, discussionId: string, passOn: Readonly<{
    draft: DiscussionGuestPassOnDraft;
    review: Readonly<{ artifactId: string }>;
}>): void {
    const { pictures: _prepared, ...draft } = passOn.draft;
    writeDiscussionGuestPassOn({ scope, address: { kind: 'discussion', discussionId }, selection: { ...draft, artifactId: passOn.review.artifactId } });
}

export function useDiscussionGuestPassOnDraft(scope: ServerAccountScope, discussionId: string) {
    const address = React.useMemo(() => ({ kind: 'discussion' as const, discussionId }), [discussionId]);
    const subscribe = React.useCallback((listener: () => void) => subscribeSessionDraft(scope, address, listener), [scope, address]);
    const read = React.useCallback(() => getSessionDraftSnapshot(scope, address)?.localSupplement.discussionGuestPassOn ?? null, [scope, address]);
    const selection = React.useSyncExternalStore(subscribe, read, () => null);
    const flush = React.useCallback(() => flushSessionDraftLocally({ scope, address }), [scope, address]);
    const clear = React.useCallback((localId: string) => {
        writeDiscussionGuestPassOn({ scope, address, clearLocalId: localId });
        fireAndForget(flush(), { tag: 'Clear guest pass-on draft', logError: false });
    }, [scope, address, flush]);
    return { selection, flush, clear };
}

export type DiscussionDraftContentOptions = Readonly<{
    replyTarget?: DiscussionReplyTargetV1;
    /** The selection owner admits persisted defaults against the current roster. */
    recipients?: readonly DiscussionParticipantRefV1[];
}>;

export type DiscussionDraft = DiscussionComposerValue & Readonly<{
    title: string;
    recipients: readonly DiscussionDraftRecipientV2[];
    setRecipients(recipients: readonly DiscussionDraftRecipientV2[]): void;
    replyTarget: DiscussionReplyTargetV1 | null;
    setReplyTarget(replyTarget: DiscussionReplyTargetV1 | null): void;
    /** New Discussion only: the people and agents invited at create (never who a message addresses). */
    participants: readonly DiscussionInitialParticipantV1[];
    setParticipants(participants: readonly DiscussionInitialParticipantV1[]): void;
    passage: DocPassageRefV1 | null;
    itemEncryptionMode?: DiscussionCommentItemModeV1;
    submitted: DiscussionDraftSubmittedContentV2 | null;
    setPassage(passage: DocPassageRefV1 | null): void;
    prepareContent(content: DiscussionMessageContentV1, options?: DiscussionDraftContentOptions): DiscussionMessageContentV1;
    status: SessionDraftStatus;
    conflict: SessionDraftConflict | null;
    setTitle(title: string): void;
    setText(text: string): void;
    setMentions(mentions: readonly ComposerStructuredInputMention[]): void;
    setComposer(value: DiscussionComposerValue): void;
    pendingMutationAttempt: SessionDiscussionDraftMutationAttempt | null;
    captureSubmittedCurrentness(attempt?: SessionDiscussionDraftMutationAttemptInput,
        submitted?: Readonly<{ content: DiscussionMessageContentV1; title?: string;
            /** What the composer sent, before addressing added its mentions; absent when nothing was added. */
            composed?: DiscussionMessageContentV1;
            retainedCurrentness?: DiscussionDraftSubmission['currentness'] }>): DiscussionDraftSubmission;
    clearAfterObservedSuccess(submission: DiscussionDraftSubmission, createdDiscussionId?: string): Promise<boolean>;
    /**
     * Dismisses a refused submission and restores the held reply to an empty composer.
     */
    releaseSubmittedAttempt(): void;
    purgePresentation(): Promise<void>;
    purgeSourcePresentation(): Promise<void>;
}>;

const NO_RECIPIENTS: readonly DiscussionParticipantRefV1[] = Object.freeze([]);
const NO_DISCUSSION_COMPOSER_VALUE: DiscussionComposerValue = Object.freeze({ text: '', mentions: Object.freeze([]) });
const parsedDocumentCache = new WeakMap<object, DiscussionDraftDocumentV2 | null>();

function parseDiscussionDraftDocument(rawDocument: unknown): DiscussionDraftDocumentV2 | null {
    if (!rawDocument || typeof rawDocument !== 'object') return null;
    if (parsedDocumentCache.has(rawDocument)) return parsedDocumentCache.get(rawDocument) ?? null;
    const parsed = DiscussionDraftDocumentV2Schema.safeParse(rawDocument);
    const result = parsed.success ? parsed.data : null;
    parsedDocumentCache.set(rawDocument, result);
    return result;
}

type RawDiscussionDraftDocumentLike = Readonly<{
    target?: Readonly<{ kind?: unknown }>;
    title?: unknown;
    recipients?: unknown;
    replyTarget?: unknown;
    participants?: unknown;
    passage?: unknown;
    submission?: unknown;
}>;

function sameNonComposerDocumentFields(left: unknown, right: unknown): boolean {
    if (left === right) return true;
    if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
    const a = left as RawDiscussionDraftDocumentLike;
    const b = right as RawDiscussionDraftDocumentLike;
    return a.target?.kind === b.target?.kind
        && a.title === b.title
        && a.recipients === b.recipients
        && a.replyTarget === b.replyTarget
        && a.participants === b.participants
        && a.passage === b.passage
        && a.submission === b.submission;
}

type NonComposerDraftFields = Readonly<{
    title: string;
    recipients: readonly DiscussionDraftRecipientV2[];
    recipientsMutationId?: string;
    replyTarget: DiscussionReplyTargetV1 | null;
    replyTargetMutationId?: string;
    participants: readonly DiscussionInitialParticipantV1[];
    participantsMutationId?: string;
    passage: DocPassageRefV1 | null;
    itemEncryptionMode?: DiscussionCommentItemModeV1;
    submitted: DiscussionDraftSubmittedContentV2 | null;
}>;

function extractNonComposerDraftFields(
    address: DiscussionDraftAddress,
    document: DiscussionDraftDocumentV2 | null,
): NonComposerDraftFields {
    const storedPassage = document?.passage?.value;
    const openPassage = (value: NonNullable<typeof storedPassage>): DocPassageRefV1 => {
        const { itemEncryptionMode: _mode, ...passage } = value;
        return passage;
    };
    return {
        title: address.kind === 'newDiscussion'
            && document?.target.kind === 'newDiscussion'
            && document.title
            && typeof document.title.value === 'string'
            ? document.title.value
            : '',
        recipients: document?.recipients?.value ?? NO_RECIPIENTS,
        recipientsMutationId: document?.recipients?.mutationId,
        replyTarget: document?.replyTarget?.value ?? null,
        replyTargetMutationId: document?.replyTarget?.mutationId,
        participants: document?.participants?.value ?? NO_RECIPIENTS,
        participantsMutationId: document?.participants?.mutationId,
        passage: storedPassage ? openPassage(storedPassage) : null,
        itemEncryptionMode: storedPassage?.itemEncryptionMode,
        submitted: document?.submission?.value ?? null,
    };
}

function readDiscussionComposerSnapshot(scope: ServerAccountScope, address: DiscussionDraftAddress) {
    const snapshot = getSessionComposerDraftSnapshot(scope, address);
    return snapshot?.targetKind === address.kind ? snapshot : null;
}

export function appendDiscussionAccountMention(scope: ServerAccountScope, address: DiscussionDraftAddress, accountId: string, label: string): void {
    const current = readCurrentDiscussionComposer(scope, address);
    const mention = buildDiscussionAccountMentionPayload(accountId, label);
    if (current.mentions.some(existing => 'ref' in existing && existing.ref === mention.ref)) return;
    const prefix = current.text && !/\s$/u.test(current.text) ? current.text + ' ' : current.text;
    const tokenText = formatInlineReferenceTokenV1(mention);
    writeDiscussionSessionDraft({ scope, address, patch: discussionComposerDraftPatch({
        text: prefix + tokenText,
        mentions: [...current.mentions, { ...mention, tokenText, start: prefix.length, end: prefix.length + tokenText.length }],
        attachments: current.attachments,
    }) });
}

export function discussionDraftFocusKey(scope: ServerAccountScope, address: DiscussionDraftAddress): string {
    return JSON.stringify([scope.serverId, scope.accountId, address.kind, address.kind === 'discussion' ? address.discussionId : address.draftId]);
}

export function readCurrentDiscussionComposer(scope: ServerAccountScope, address: DiscussionDraftAddress): DiscussionComposerValue {
    return readDiscussionComposerValue(readDiscussionComposerSnapshot(scope, address));
}

function readDiscussionComposerValue(snapshot: ReturnType<typeof readDiscussionComposerSnapshot>): DiscussionComposerValue {
    const text = typeof snapshot?.composer.text.value === 'string' ? snapshot.composer.text.value : '';
    const rawAttachments = snapshot?.composer.attachments.value;
    const attachments = Array.isArray(rawAttachments) && rawAttachments.length > 0
        ? DiscussionDraftDocumentV2Schema.shape.composer.shape.attachments.shape.value.safeParse(rawAttachments)
        : null;
    return { text, mentions: parseComposerStructuredInputMentionsForText(snapshot?.composer.mentions.value, text).mentions,
        ...(attachments?.success && attachments.data.length > 0 ? { attachments: attachments.data } : {}) };
}

function readDiscussionDraftFields(
    scope: ServerAccountScope,
    address: DiscussionDraftAddress,
    composer?: DiscussionComposerValue,
): DiscussionComposerValue & NonComposerDraftFields {
    const snapshot = readDiscussionComposerSnapshot(scope, address);
    const document = parseDiscussionDraftDocument(getSessionDraftSnapshot(scope, address)?.document);
    return {
        ...(composer ?? readDiscussionComposerValue(snapshot)),
        ...extractNonComposerDraftFields(address, document),
    };
}

type DiscussionDraftView = Readonly<{
    status: SessionDraftStatus;
    conflict: SessionDraftConflict | null;
    attempt: SessionDiscussionDraftMutationAttempt | null;
    fields: ReturnType<typeof readDiscussionDraftFields>;
}>;

function mentionValues(mentions: readonly ComposerStructuredInputMention[]): readonly StrictJsonValue[] {
    return mentions.map(mention => StrictJsonValueSchema.parse(mention));
}

/** Admit an edited text/mention pair once, before it enters synchronized draft custody. */
function discussionComposerDraftPatch(value: DiscussionComposerValue) {
    return {
        text: value.text,
        mentions: mentionValues(parseComposerStructuredInputMentionsForText(value.mentions, value.text).mentions),
        ...(value.attachments === undefined ? {} : { attachments: value.attachments.map(record => StrictJsonValueSchema.parse(record)) }),
    };
}

function sameAddress(left: DiscussionDraftAddress, right: DiscussionDraftAddress): boolean {
    return canonicalSessionDraftAddressV2(left) === canonicalSessionDraftAddressV2(right);
}

function sameScope(left: ServerAccountScope, right: ServerAccountScope): boolean {
    return left.serverId === right.serverId && left.accountId === right.accountId;
}

/**
 * An explicit "Ask <someone>" from elsewhere in the app: fills an empty draft with an addressed request
 * the person still reads and sends — a new Discussion (with its title), or a reply in an existing one.
 * Words already in that draft are never replaced. An explicit message reply replaces the old
 * passage/reply context in the same patch, even when those words are retained. A fresh draft can
 * preselect participants independently of who the first message addresses.
 */
export function seedDiscussionDraft(input: DiscussionComposerValue & Readonly<{
    scope: ServerAccountScope;
    address?: DiscussionDraftAddress;
    title?: string;
    participants?: readonly DiscussionInitialParticipantV1[];
    replyTarget?: Extract<DiscussionReplyTargetV1, { kind: 'message' }>;
    /** An explicit Task report appends to this Discussion's private draft. */
    appendTaskReport?: true;
}>): boolean {
    const address: DiscussionDraftAddress = input.address ?? { kind: 'newDiscussion' };
    const current = readDiscussionDraftFields(input.scope, address);
    if (input.appendTaskReport) {
        const task = input.attachments?.[0];
        if (address.kind !== 'discussion' || !task) return false;
        const attachments = current.attachments ?? [];
        if (attachments.some(attachment => attachment.instanceId === task.instanceId)) return false;
        const taskKey = buildComposerAttachmentDedupeKeyV1(task.attachment, task.key, task.instanceId);
        const prefix = current.text && input.text ? current.text + '\n\n' : current.text;
        writeDiscussionSessionDraft({
            scope: input.scope,
            address,
            patch: discussionComposerDraftPatch({
                text: prefix + input.text,
                mentions: [...current.mentions, ...input.mentions.map(mention => ({
                    ...mention, start: mention.start + prefix.length, end: mention.end + prefix.length,
                }))],
                attachments: [...attachments.filter(attachment =>
                    buildComposerAttachmentDedupeKeyV1(attachment.attachment, attachment.key, attachment.instanceId) !== taskKey), task],
            }),
        });
        return true;
    }
    const seedComposer = !current.text.trim() && !current.title.trim() && !current.attachments?.length;
    if (!seedComposer && !input.replyTarget) return false;
    writeDiscussionSessionDraft({
        scope: input.scope,
        address,
        patch: {
            ...(seedComposer ? {
                ...(address.kind === 'newDiscussion' && input.title !== undefined ? { title: input.title } : {}),
                ...(address.kind === 'newDiscussion' && current.participants.length === 0 && input.participants?.length
                    ? { participants: input.participants } : {}),
                ...discussionComposerDraftPatch(input),
            } : {}),
            ...(input.replyTarget ? { replyTarget: input.replyTarget, passage: null } : {}),
        },
    });
    return seedComposer;
}

/** Whether a Discussion draft holds any words. Its subscriber renders when that answer changes, not per keystroke. */
export function useDiscussionDraftHasText(params: Readonly<{ scope: ServerAccountScope; address: DiscussionDraftAddress; enabled: boolean }>): boolean {
    const { scope, address, enabled } = params;
    const subscribe = React.useCallback((listener: () => void) => subscribeSessionDraft(scope, address, listener), [address, scope]);
    const read = React.useCallback(() => {
        if (!enabled) return false;
        const text = readDiscussionComposerSnapshot(scope, address)?.composer.text.value;
        return typeof text === 'string' && text.trim() !== '';
    }, [address, enabled, scope]);
    return React.useSyncExternalStore(subscribe, read, read);
}

/**
 * Narrow selector for the Session (agent) a Discussion draft addresses first, by its label: `null` while the
 * draft addresses none. Plain-text keystrokes leave `composer.mentions` unchanged, so subscribers do 0 Zod parses
 * and 0 re-renders.
 */
export function useDiscussionDraftSessionMentionLabel(params: Readonly<{
    scope: ServerAccountScope;
    address: DiscussionDraftAddress;
}>): string | null {
    const scope = React.useMemo<ServerAccountScope>(() => ({
        serverId: params.scope.serverId,
        accountId: params.scope.accountId,
    }), [params.scope.accountId, params.scope.serverId]);
    const addressKey = canonicalSessionDraftAddressV2(params.address);
    const address = React.useMemo<DiscussionDraftAddress>(() => params.address, [addressKey]);
    const subscribe = React.useCallback(
        (listener: () => void) => subscribeSessionDraft(scope, address, listener),
        [address, scope],
    );
    const readSessionMentionLabel = React.useMemo(() => {
        let cachedField: unknown;
        let cachedResult: string | null = null;
        return () => {
            const next = readDiscussionComposerSnapshot(scope, address);
            const mentionsField = next?.composer.mentions;
            if (mentionsField === cachedField) return cachedResult;
            cachedField = mentionsField;
            const raw = mentionsField?.value;
            const mention = Array.isArray(raw) ? raw.find(
                (entry) => entry !== null && typeof entry === 'object' && 'kind' in entry && entry.kind === MENTION_KIND_V1.session,
            ) : undefined;
            cachedResult = mention === undefined ? null
                : mention !== null && typeof mention === 'object' && 'label' in mention && typeof mention.label === 'string' && mention.label.trim()
                    ? mention.label.trim().replace(/^@/, '') : '';
            return cachedResult;
        };
    }, [address, scope]);
    return React.useSyncExternalStore(subscribe, readSessionMentionLabel, readSessionMentionLabel);
}

/**
 * React projection over the synchronized V2 draft repository. This hook owns
 * no persistence, retry queue or draft lifecycle; desktop and mobile consumers
 * therefore observe the same exact Home/Account/address document.
 */
type DiscussionDraftViewParams = Readonly<{
    scope: ServerAccountScope;
    accountLifetime?: ServerAccountScopeLifetime;
    address: DiscussionDraftAddress;
    /** A correction's wording stays on the device even when the Discussion is shared. */
    deviceLocal?: true;
    /**
     * `false` for a page that hosts the composer but never reads its text: a keystroke then renders only
     * the composer, and `text`/`mentions` read empty here. Send-time reads (`captureSubmittedCurrentness`,
     * `prepareContent`) always read the current document.
     */
    composer?: boolean;
}>;

function useDiscussionDraftView(params: DiscussionDraftViewParams) {
    const scope = React.useMemo<ServerAccountScope>(() => ({
        serverId: params.scope.serverId,
        accountId: params.scope.accountId,
    }), [params.scope.accountId, params.scope.serverId]);
    const addressKey = canonicalSessionDraftAddressV2(params.address);
    const address = React.useMemo<DiscussionDraftAddress>(() => params.address, [addressKey]);
    const subscribe = React.useCallback(
        (listener: () => void) => subscribeSessionDraft(scope, address, listener),
        [address, scope],
    );
    const includeComposer = params.composer ?? true;
    const { accountLifetime, deviceLocal } = params;
    React.useEffect(() => {
        if (!includeComposer) return;
        const restore = deviceLocal ? reloadSessionDraftFromLocalPersistence({ scope, address })
            : accountLifetime
                ? whenSyncRuntimeReady().then(({ sync }) => sync.prepareSessionDraftSurface(accountLifetime, [address], { demand: 'held' }))
                : materializeExactSessionDraft(scope, address, undefined, 'held');
        fireAndForget(restore, { tag: 'DiscussionDraft.restore' });
    }, [accountLifetime, address, deviceLocal, includeComposer, scope]);
    // One retained view of what this hook reads; a write that changes none of it (a page's view of a
    // keystroke, a revision or timestamp) keeps the view and renders nothing.
    const readView = React.useMemo(() => {
        let source: ReturnType<typeof readDiscussionComposerSnapshot> | undefined;
        let sourceRawDoc: unknown;
        let cachedNonComposer: NonComposerDraftFields | undefined;
        let cachedMentionsField: unknown;
        let cachedMentions: readonly ComposerStructuredInputMention[] = NO_DISCUSSION_COMPOSER_VALUE.mentions;
        let cachedAttachmentsField: unknown;
        let cachedAttachments: DiscussionComposerValue['attachments'];
        let view: DiscussionDraftView | undefined;
        return () => {
            const next = readDiscussionComposerSnapshot(scope, address);
            const rawDoc = getSessionDraftSnapshot(scope, address)?.document ?? null;
            if (view !== undefined && next === source && rawDoc === sourceRawDoc) return view;
            // A queued save presents the same way as a clean draft on the page without composer fields.
            const saveStatus = next?.status ?? 'clean';
            const status = !includeComposer && saveStatus === 'pending' ? 'clean' : saveStatus;
            const conflict = next?.conflict ?? null;
            const attempt = next?.localSupplement.discussionMutationAttempt ?? null;
            const nonComposerUnchanged = cachedNonComposer !== undefined && sameNonComposerDocumentFields(rawDoc, sourceRawDoc);
            if (!includeComposer && view !== undefined && nonComposerUnchanged
                && status === view.status && conflict === view.conflict && attempt === view.attempt) {
                source = next;
                sourceRawDoc = rawDoc;
                return view;
            }
            if (!nonComposerUnchanged) {
                cachedNonComposer = extractNonComposerDraftFields(address, parseDiscussionDraftDocument(rawDoc));
            }
            source = next;
            sourceRawDoc = rawDoc;
            let composerValue: DiscussionComposerValue;
            if (!includeComposer) {
                composerValue = NO_DISCUSSION_COMPOSER_VALUE;
            } else {
                const text = typeof next?.composer.text.value === 'string' ? next.composer.text.value : '';
                const mentionsField = next?.composer.mentions;
                if (mentionsField !== cachedMentionsField || cachedMentions.length > 0) {
                    cachedMentionsField = mentionsField;
                    cachedMentions = parseComposerStructuredInputMentionsForText(mentionsField?.value, text).mentions;
                }
                const attachmentsField = next?.composer.attachments;
                if (attachmentsField !== cachedAttachmentsField) {
                    cachedAttachmentsField = attachmentsField;
                    const rawAttachments = attachmentsField?.value;
                    const parsedAttachments = Array.isArray(rawAttachments) && rawAttachments.length > 0
                        ? DiscussionDraftDocumentV2Schema.shape.composer.shape.attachments.shape.value.safeParse(rawAttachments)
                        : null;
                    cachedAttachments = parsedAttachments?.success && parsedAttachments.data.length > 0
                        ? parsedAttachments.data : undefined;
                }
                composerValue = {
                    text,
                    mentions: cachedMentions,
                    ...(cachedAttachments ? { attachments: cachedAttachments } : {}),
                };
            }
            const nextView: DiscussionDraftView = {
                status,
                conflict,
                attempt,
                fields: { ...composerValue, ...cachedNonComposer! },
            };
            view = nonComposerUnchanged && includeComposer
                ? (view && view.status === nextView.status && view.conflict === nextView.conflict
                    && view.attempt === nextView.attempt && view.fields.text === nextView.fields.text
                    && view.fields.mentions === nextView.fields.mentions
                    && view.fields.attachments === nextView.fields.attachments ? view : nextView)
                : retainDeep(view, nextView);
            return view;
        };
    }, [address, includeComposer, scope]);
    const view = React.useSyncExternalStore(subscribe, readView, readView);
    return { scope, address, addressKey, view };
}

/** Subscribe to the input without giving it a second save schedule. */
export function useDiscussionDraftComposerValue(
    params: Omit<DiscussionDraftViewParams, 'composer'>,
): DiscussionComposerValue {
    const { view: { fields: { text, mentions, attachments } } } = useDiscussionDraftView(params);
    return React.useMemo(() => ({ text, mentions, attachments }), [text, mentions, attachments]);
}

export function useDiscussionDraft(params: DiscussionDraftViewParams): DiscussionDraft {
    const { deviceLocal } = params;
    const { scope, address, addressKey, view } = useDiscussionDraftView(params);
    const fields = view.fields;
    const text = fields.text;
    const mentions = fields.mentions;
    const attachments = fields.attachments;
    const title = fields.title;
    const passage = fields.passage;
    const replyTarget = React.useMemo(() => fields.replyTarget, [fields.replyTargetMutationId, scope, address]);
    // The canonical field mutation id binds its immutable value. Text edits
    // clone the private document but must not rebuild the recipient picker.
    const recipients = React.useMemo(() => fields.recipients, [fields.recipientsMutationId, scope, address]);
    const participants = React.useMemo(() => fields.participants, [fields.participantsMutationId, scope, address]);
    const attempt = view.attempt;
    const attemptLocalId = attempt?.kind === 'create' ? attempt.creationLocalId : attempt?.localId;
    const submitted = attemptLocalId && fields.submitted?.attemptLocalId === attemptLocalId ? fields.submitted : null;
    const persistDraftNow = React.useCallback(() => {
        fireAndForget(flushSessionDraft({ scope, address }), { tag: 'DiscussionDraft.autosave' });
    }, [scope, address]);
    const draftText = React.useMemo(() => ({
        getLength: () => {
            const text = readDiscussionComposerSnapshot(scope, address)?.composer.text.value;
            return typeof text === 'string' ? text.length : 0;
        },
    }), [scope, address]);
    const { armDebouncedPersist: scheduleDraftSave } = useNewSessionDraftAutoPersist({
        persistDraftNow, draftText, persistenceEnabled: !deviceLocal,
        draftIdentity: JSON.stringify([serverAccountScopeKeySuffix(scope), addressKey]),
    });
    const writeDraftEdit = React.useCallback((patch: DiscussionSessionDraftPatch) => {
        if (writeDiscussionSessionDraft({ scope, address, patch, deviceLocal })) scheduleDraftSave();
    }, [address, deviceLocal, scope, scheduleDraftSave]);
    const setPassage = React.useCallback((value: DocPassageRefV1 | null) => {
        writeDraftEdit({ passage: value });
    }, [writeDraftEdit]);
    const setRecipients = React.useCallback((value: readonly DiscussionDraftRecipientV2[]) => {
        writeDraftEdit({ recipients: value });
    }, [writeDraftEdit]);
    const setReplyTarget = React.useCallback((value: DiscussionReplyTargetV1 | null) => {
        writeDraftEdit({ replyTarget: value });
    }, [writeDraftEdit]);
    const setParticipants = React.useCallback((value: readonly DiscussionInitialParticipantV1[]) => {
        if (address.kind !== 'newDiscussion') {
            throw new Error('An existing discussion invites through the participant Action');
        }
        writeDraftEdit({
            participants: includeMentionedDiscussionParticipants(value, readDiscussionDraftFields(scope, address).mentions, scope.accountId),
        });
    }, [address, scope, writeDraftEdit]);
    const prepareContent = React.useCallback((content: DiscussionMessageContentV1,
        options?: DiscussionDraftContentOptions): DiscussionMessageContentV1 => {
        const basis = readDiscussionDraftFields(scope, address);
        return prepareDiscussionContentForPassage({ content: prepareDiscussionContentForRecipients({
            content, recipients: options?.recipients ?? basis.recipients.filter(recipient => recipient.kind !== 'model'), replyTarget: options?.replyTarget ?? basis.replyTarget ?? undefined,
        }), passage: basis.passage });
    }, [address, scope]);

    const setComposer = React.useCallback((value: DiscussionComposerValue) => {
        const invited = address.kind === 'newDiscussion' && value.mentions.length > 0
            ? readDiscussionDraftFields(scope, address).participants : null;
        const participants = invited && includeMentionedDiscussionParticipants(invited, value.mentions, scope.accountId);
        writeDraftEdit({ ...discussionComposerDraftPatch(value),
            ...(participants && participants !== invited ? { participants } : {}) });
    }, [address, scope, writeDraftEdit]);

    const setText = React.useCallback((nextText: string) => {
        const current = readDiscussionDraftFields(scope, address);
        writeDraftEdit({
            text: nextText,
            mentions: mentionValues(reconcileStructuredInputMentionsWithText({
                previousText: current.text,
                nextText,
                mentions: current.mentions,
            })),
        });
    }, [address, scope, writeDraftEdit]);

    const setMentions = React.useCallback((nextMentions: readonly ComposerStructuredInputMention[]) => {
        const currentText = readDiscussionComposerSnapshot(scope, address)?.composer.text.value ?? '';
        writeDraftEdit({ mentions: discussionComposerDraftPatch({ text: currentText, mentions: nextMentions }).mentions });
    }, [address, scope, writeDraftEdit]);

    const setTitle = React.useCallback((nextTitle: string) => {
        if (address.kind !== 'newDiscussion') {
            throw new Error('An existing discussion title is changed through the rename Action');
        }
        writeDraftEdit({ title: nextTitle });
    }, [address, writeDraftEdit]);

    const captureSubmittedCurrentness = React.useCallback<DiscussionDraft['captureSubmittedCurrentness']>((attempt, submitted) => {
        if (attempt) {
            const current = readDiscussionDraftFields(scope, address);
            const content = submitted?.content ?? prepareDiscussionContentForPassage({ content: prepareDiscussionContentForRecipients({
                content: buildDiscussionContent(current.text, current.mentions), recipients: current.recipients.filter(recipient => recipient.kind !== 'model'),
                replyTarget: attempt.replyTarget ?? current.replyTarget ?? undefined,
            }), passage: current.passage });
            const title = attempt.kind === 'create' ? submitted?.title ?? resolveDiscussionCreationTitle({ title: current.title, text: current.text }) ?? undefined : undefined;
            writeDiscussionSessionDraft({ scope, address, deviceLocal, patch: { submission: {
                attemptLocalId: attempt.kind === 'create' ? attempt.creationLocalId : attempt.localId,
                content, ...(title === undefined ? {} : { title }),
            } } });
        }
        const fieldIds = discussionSubmittedDraftFields(address);
        const captured = captureSessionDraftCurrentness({ scope, address, fieldIds });
        // A mounted review can submit its earlier question while the thread
        // already holds the next one. Clear only the drafted fields it took;
        // the submission just written above belongs to this fresh attempt.
        const mutationIds = { ...captured.mutationIds };
        if (submitted?.retainedCurrentness) {
            for (const field of fieldIds) {
                if (field === 'submission') continue;
                delete mutationIds[field];
                const retained = submitted.retainedCurrentness.mutationIds[field];
                if (retained !== undefined) mutationIds[field] = retained;
            }
        }
        if (submitted) {
            // Only what this message posted leaves the draft: Workflow preparation posts the text without the
            // selections, and a sticker goes out at once beside the text still being written.
            const drafted = projectDiscussionEntryParts(readDiscussionDraftFields(scope, address).attachments, scope.accountId);
            const posted = readDiscussionMessagePartsV1(submitted.content);
            if (!drafted?.every(entry => posted.some(part => sameStrictJsonValue(part, entry)))) delete mutationIds['composer.attachments'];
            if (readDiscussionMessagePartsV1(submitted.composed ?? submitted.content).every(part => part.t === 'expression')) {
                for (const field of COMPOSER_TEXT_FIELD_IDS) delete mutationIds[field];
            }
        }
        const currentness = { ...captured, mutationIds };
        if (attempt) {
            writeSessionDraftLocalSupplement({
                scope,
                address,
                patch: { discussionMutationAttempt: { ...attempt, currentness } as SessionDiscussionDraftMutationAttempt },
            });
        }
        return {
            scope,
            address,
            currentness,
        };
    }, [address, deviceLocal, scope]);

    const clearAfterObservedSuccess = React.useCallback(async (
        submission: DiscussionDraftSubmission,
        createdDiscussionId?: string,
    ): Promise<boolean> => {
        if (!sameScope(submission.scope, scope) || !sameAddress(submission.address, address)) return false;
        const cleared = clearObservedDiscussionDraft(submission);
        if (deviceLocal) {
            await flushSessionDraftLocally({ scope, address });
            return cleared;
        }
        // What the sent fields leave behind is the next question, typed in the same editor. Move it to
        // its confirmed address before the surface starts reading the thread draft.
        if (address.kind === 'newDiscussion' && createdDiscussionId) {
            const next = readDiscussionDraftFields(scope, address);
            if ((next.text.trim() || next.attachments?.length) && seedDiscussionDraft({ scope,
                address: { kind: 'discussion', discussionId: createdDiscussionId },
                text: next.text, mentions: next.mentions, attachments: next.attachments })) {
                clearSessionDraftCurrentnessLocal({ scope, address, fieldIds: COMPOSER_FIELD_IDS,
                    currentness: captureSessionDraftCurrentness({ scope, address, fieldIds: COMPOSER_FIELD_IDS }) });
            }
        }
        await saveSessionDraftsForSend({ scope });
        // The canonical draft synchronizer retains the pending clear on failure.
        // It is independent of opening the committed resource.
        void flushSessionDraft({ scope, address }).catch(() => undefined);
        return cleared;
    }, [address, deviceLocal, scope]);

    const releaseSubmittedAttempt = React.useCallback((): void => {
        releaseDiscussionDraftSubmission({ scope, address });
    }, [address, scope]);

    const purgePresentation = React.useCallback(async (): Promise<void> => {
        await purgeSessionDraftPresentation({ scope, address, preserveDiscussionText: true });
    }, [address, scope]);
    const purgeSourcePresentation = React.useCallback(async (): Promise<void> => {
        await purgeSessionDraftPresentation({ scope, address, fieldIds: ['passage', 'submission', 'replyTarget'] });
    }, [address, scope]);

    return React.useMemo(() => ({
        title,
        text,
        mentions,
        attachments,
        recipients,
        setRecipients,
        replyTarget,
        setReplyTarget,
        participants,
        setParticipants,
        passage,
        itemEncryptionMode: fields.itemEncryptionMode,
        submitted,
        setPassage,
        prepareContent,
        pendingMutationAttempt: view.attempt,
        status: view.status,
        conflict: view.conflict,
        setTitle,
        setText,
        setMentions,
        setComposer,
        captureSubmittedCurrentness,
        clearAfterObservedSuccess,
        releaseSubmittedAttempt,
        purgePresentation,
        purgeSourcePresentation,
    }), [
        captureSubmittedCurrentness,
        clearAfterObservedSuccess,
        releaseSubmittedAttempt,
        purgePresentation,
        purgeSourcePresentation,
        mentions,
        attachments,
        recipients,
        setRecipients,
        replyTarget,
        setReplyTarget,
        participants,
        setParticipants,
        passage,
        fields.itemEncryptionMode,
        submitted,
        setPassage,
        prepareContent,
        view.attempt,
        setComposer,
        setMentions,
        setText,
        setTitle,
        view.conflict,
        view.status,
        text,
        title,
    ]);
}
