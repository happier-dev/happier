/// <reference lib="dom" />

import {
    decodeBase64, decodePlainArtifactStoredContent,
    openPublicShareDataKeyV1, openSessionDataKeyBundle,
    readStoredContentPublicShareSecretV1, StoredContentPublicShareReadResponseV1Schema,
    ArtifactBlobReferenceV1Schema, artifactHtmlBundleFromBodyV1, isArtifactHtmlHeaderV1,
    readSessionDataKeyBundleV0, openAesGcmPayloadWebCrypto, type ArtifactHtmlBundleV1,
    WidgetDefinitionV1StoredSchema, getWidgetSharedInputIssuesV1, isWidgetDefinitionPubliclyRenderableV1, readWidgetDefinitionNetworkOverrideV1, type WidgetDefinitionV1,
    readPublicPageV1, type PublicPageBodyV1, type PublicShareReviewOpenV1,
} from "@happier-dev/protocol/sharing/public-viewer";
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, PUBLIC_PAGE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { openArtifactSealedHeaderV1 } from '@happier-dev/protocol/artifacts/artifactSealedForV1';
import { createPublicShareReviewClient, PUBLIC_SHARE_GUEST_SECRET_HEADER } from './publicShareReviewClient';
import { mountPublicShareReviewPanel, PUBLIC_SHARE_UNAVAILABLE_COPY, type PublicShareReviewDraft } from './publicShareReviewPanel';
import { createMarkdownReviewAnchorsV1 } from './markdownReviewAnchors';
import { renderArtifactHtmlViewer } from './artifactHtmlViewer';
import { StoredContentPublicShareVisualReadResponseV1Schema } from '@happier-dev/protocol/sharing/public-viewer';
import { isSessionSurfaceItemIdentityCorrespondingV1, SessionSurfaceItemV1StoredSchema, type SessionSurfaceItemV1 } from '@happier-dev/protocol/sessions/board/item';
import { readSessionTranscriptSurfaceItemReferencesV1, type SessionTranscriptSurfaceItemReferenceInputV1 } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { classifyWorkerUpdateEventV1, composeSessionWorkerUpdateHeadlineV1, readWorkerAnswerPreviewTextV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { readSessionMessageInvocationV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageInvocationV1';
import type { SessionMessageRole } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';
import { HOME_PICTURE_UPLOAD_IDS_META_KEY, HomePictureUploadIdsV1Schema } from '@happier-dev/protocol/sessions/messages/homePictureUploadIdsV1';
import { SESSION_MEDIA_IMAGE_MIME_TYPES_V1 } from '@happier-dev/protocol/sessions/messages/sessionMediaV1';
import { getWidgetSizeFootprintV1 } from '@happier-dev/protocol/widgets/widgetPresentationV1';
import { BOARD_CANVAS_METRICS } from '../../../../../../ui/sources/components/boards/model/boardCanvasGeometry';
import { z } from 'zod/mini';
import { readWorkflowDefinitionTitleV1 } from '@happier-dev/protocol/workflows/workflowDefinitionTitleV1';
import { readPublicSessionVisualMessages } from './publicSessionVisuals';
import type { UiSurfaceNetworkRequestV1 } from '@happier-dev/protocol/plugins/contributions/ui/hostedHtmlCapabilitiesV1';
import { INLINE_REFERENCE_ATTACHMENT_SCHEME_V1, scanInlineReferenceTokensV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { projectInlineReferenceLabelsV1 } from '@happier-dev/protocol/sessions/messages/sessionInputReferenceProjectionV1';
import { compareTranscriptMessagesOldestFirst, readMessageDisplayText, type Message, type TranscriptOrderFields } from '@happier-dev/session-core/messages';
import { readPublishedSessionTranscript } from '@happier-dev/session-core/transcript';
import { normalizeToolCallForRendering, resolveToolRowPresentation, type ToolStatusIndicatorKind } from '@happier-dev/session-core/tools';
import type { ArtifactReadOnlyViewerInputV1, ArtifactReadOnlyViewerV1 } from '@happier-dev/plugin-sdk/ui';

const RATE_LIMITED_COPY = "Too many requests. Try again in a moment.";

export type PublicSessionVisualResult = { status: 'ready'; item: SessionSurfaceItemV1; networkOff: boolean }
    | { status: 'unavailable' | 'invalid_content' | 'network_error' | 'rate_limited' };
export type PublicSessionOpenedMessage = Readonly<{
    id: string; publishedSessionId: string; seq: number; localId: string | null; createdAt: number; raw: unknown;
    reference: SessionTranscriptSurfaceItemReferenceInputV1 | null;
    messageRole?: SessionMessageRole;
    pictures?: readonly PublicSessionPicture[];
    loadVisual?: (referenceIndex?: number, signal?: AbortSignal) => Promise<PublicSessionVisualResult>;
}>;

type PublicSessionPicture = (signal: AbortSignal) => Promise<Blob | null>;
const publicUserPictureMeta = z.object({ role: z.literal('user'), meta: z.object({ [HOME_PICTURE_UPLOAD_IDS_META_KEY]: HomePictureUploadIdsV1Schema }) });

export type PublicShareViewerResult =
    | { status: "ready"; title: string; reviewQuestion?: string; sharerName?: string; text: string; publicPage?: PublicPageBodyV1; mime?: string; networkOff?: boolean; messages?: readonly PublicSessionOpenedMessage[]; html?: ArtifactHtmlBundleV1; widgetDefinition?: WidgetDefinitionV1; binary?: { bytes: Uint8Array; mime: string }; artifact?: { kind: string; header: ArtifactReadOnlyViewerInputV1['header']; body: ArtifactReadOnlyViewerInputV1['body'] }; revision?: number; encrypted?: boolean; review?: PublicShareViewerReview; nextBeforeSeq: number | null; messagesAccessToken: string | null }
    | { status: "invalid_link" | "unavailable" | "invalid_content" | "consent_required" | "network_error" | "rate_limited" | "metadata_privacy_upgrade_required" };

/** What an admitted Artifact link says about guest comments, with what this visit needs to take part. */
export type PublicShareViewerReview = Readonly<{ open: PublicShareReviewOpenV1; lookupId: string; fragmentSecret: string; guestSecret: string; consent: boolean }>;

interface ViewerInput {
    location: Pick<Location, "pathname" | "hash" | "origin">;
    fetch: typeof fetch;
    consent?: boolean;
    beforeSeq?: number;
    messagesAccessToken?: string | null;
    /** This device's guest secret for a link (see `readPublicShareGuestSecret`); sent on the content read too. */
    guestSecret?: (lookupId: string) => string;
}

function record(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

async function readPublicShareResponseBody(response: Response): Promise<
    { status: "ready"; value: unknown } | { status: "network_error" | "invalid_content" }
> {
    let text: string;
    try { text = await response.text(); } catch { return { status: "network_error" }; }
    try { return { status: "ready", value: JSON.parse(text) }; } catch { return { status: "invalid_content" }; }
}

function isPublicShareNetworkFailure(status: number): boolean {
    return status === 503 || status === 504;
}

/** What an Agent event says to a reader; null when it has no words and its row only keeps its place in the transcript. */
function readTranscriptEventWords(event: Extract<Message, { kind: 'agent-event' }>['event']):
    Readonly<{ heading: string; text: string | null }> | null {
    if (event.type === 'worker-report') return {
        heading: composeSessionWorkerUpdateHeadlineV1({ ownerState: 'published', wake: 'published' }), text: event.summary,
    };
    if (event.type === 'worker-update') {
        const { update } = event;
        const outcome = classifyWorkerUpdateEventV1(update);
        // As in the app: a reader learns that a helper failed, never the raw cause it left behind.
        const cause = update.runtimeIssueV1 !== undefined || outcome === 'failed_or_stopped'
            || (update.workerKind === 'workflow_run' && outcome !== 'finished');
        // "Failed" or "Stopped" alone would read as the outcome of the shared Session itself.
        const unnamed = update.workerKind === 'session' && outcome === 'failed_or_stopped'
            && update.headline.trim() === composeSessionWorkerUpdateHeadlineV1(update);
        return { heading: unnamed ? `Helper ${update.headline.trim().toLowerCase()}` : update.headline, text: cause ? null : update.result ?? null };
    }
    const sent = event.type === 'message' ? readSessionMessageInvocationV1(event) : null;
    return sent && event.type === 'message' ? { heading: sent.reply === 'none' ? 'Sent' : 'Asked', text: event.message } : null;
}

/** A Workflow step answers with its report: a reader gets its words, like a helper's report, never its data. */
function readPublicMessageText(message: Extract<Message, { kind: 'user-text' | 'agent-text' }>): string {
    const text = readMessageDisplayText(message);
    return message.kind === 'agent-text' ? readWorkerAnswerPreviewTextV1(text) : text;
}

export function readPublicSessionTranscriptText(messages: readonly PublicSessionOpenedMessage[]): string {
    return readPublishedSessionTranscript(messages).messages.flatMap(message => {
        if (message.kind === 'user-text' || message.kind === 'agent-text') return [readPublicMessageText(message)];
        if (message.kind === 'tool-call') return [resolveToolRowPresentation(normalizeToolCallForRendering(message.tool)).title];
        const words = readTranscriptEventWords(message.event);
        return words ? [[words.heading, words.text].filter(part => part !== null).join('\n')] : [];
    }).join('\n\n');
}

export async function loadPublicShareViewerContent(input: ViewerInput): Promise<PublicShareViewerResult> {
    const secret = readStoredContentPublicShareSecretV1(input.location.hash);
    const match = /^\/s\/([^/]+)\/?$/.exec(input.location.pathname);
    if (!secret || !match) return { status: "invalid_link" };
    let lookupId: string;
    try { lookupId = decodeURIComponent(match[1]); } catch { return { status: "invalid_link" }; }
    const url = new URL(`/v1/public-shares/${encodeURIComponent(lookupId)}/content`, input.location.origin);
    if (input.consent) url.searchParams.set("consent", "true");
    if (input.beforeSeq !== undefined) url.searchParams.set("beforeSeq", String(input.beforeSeq));
    const guestSecret = input.guestSecret?.(lookupId);
    const headers: Record<string, string> = {
        ...(input.messagesAccessToken ? { "x-public-share-messages-access-token": input.messagesAccessToken } : {}),
        ...(guestSecret ? { [PUBLIC_SHARE_GUEST_SECRET_HEADER]: guestSecret } : {}),
    };
    let response: Response;
    try {
        response = await input.fetch(url.toString(), {
            credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", cache: "no-store",
            ...(Object.keys(headers).length > 0 ? { headers } : {}),
        });
    } catch { return { status: "network_error" }; }
    if (isPublicShareNetworkFailure(response.status)) return { status: "network_error" };
    if (response.status === 429) return { status: "rate_limited" };
    const body = await readPublicShareResponseBody(response);
    if (body.status !== "ready") return { status: response.ok ? body.status : "unavailable" };
    const raw = body.value;
    if (!response.ok) {
        if (response.status === 409 && record(raw)?.code === "metadata_privacy_upgrade_required") return { status: "metadata_privacy_upgrade_required" };
        if (response.status === 403 && record(raw)?.requiresConsent === true) return { status: "consent_required" };
        return { status: "unavailable" };
    }
    const parsed = StoredContentPublicShareReadResponseV1Schema.safeParse(raw);
    if (!parsed.success || parsed.data.keyDerivation !== "fragment_v1") return { status: "invalid_content" };
    const share = parsed.data;
    const key = share.encryptionMode === "e2ee" && share.encryptedDataKey
        ? openPublicShareDataKeyV1({ encryptedDataKey: share.encryptedDataKey, secret }) : null;
    if (share.encryptionMode === "e2ee" && !key) return { status: "invalid_link" };
    const open = async (encoded: string): Promise<unknown> => {
        if (share.encryptionMode === "plain") {
            const value = decodePlainArtifactStoredContent(encoded);
            if (value === null) throw new Error("Invalid plain content");
            return value;
        }
        const opened = await openSessionDataKeyBundle(decodeBase64(encoded), key!);
        if (opened.status !== "authenticated") throw new Error("Content authentication failed");
        return opened.value;
    };
    try {
        if (share.content.kind === "artifact") {
            const stored = record(await open(share.content.header));
            const header = share.encryptionMode === 'plain' ? stored : openArtifactSealedHeaderV1(stored, share.subject.id)?.header;
            if (!header) return { status: 'invalid_content' };
            const review = share.review && guestSecret ? {
                open: share.review, lookupId, fragmentSecret: secret, guestSecret, consent: input.consent === true,
            } satisfies PublicShareViewerReview : undefined;
            const artifactAccess = {
                networkOff: share.networkOff,
                encrypted: share.encryptionMode === 'e2ee',
                revision: share.content.bodyVersion,
                ...(review ? { review } : {}),
            };
            if (header.kind === PUBLIC_PAGE_ARTIFACT_KIND_V1) {
                const body = record(await open(share.content.body).catch(() => null));
                const publicPage = readPublicPageV1(header, body?.body);
                if (!publicPage) return { status: 'unavailable' };
                return { status: 'ready', title: publicPage.title.trim() || 'Shared content', text: '', publicPage, ...artifactAccess,
                    nextBeforeSeq: null, messagesAccessToken: null };
            }
            const body = record(await open(share.content.body));
            if (!body) return { status: 'invalid_content' };
            if (header.kind === 'widget-definition.v1') {
                if (header.v !== 1 || typeof body.body !== 'string') return { status: 'invalid_content' };
                const stored: unknown = JSON.parse(body.body);
                const definition = WidgetDefinitionV1StoredSchema.parse(stored);
                if (definition.id !== share.subject.id || getWidgetSharedInputIssuesV1({ id: definition.id,
                    definition: { kind: 'inline', definition: stored } }).length > 0) return { status: 'invalid_content' };
                return { status: 'ready', title: definition.name, text: '', widgetDefinition: definition, ...artifactAccess,
                    nextBeforeSeq: null, messagesAccessToken: null };
            }
            let html: ArtifactHtmlBundleV1 | undefined;
            let binary: { bytes: Uint8Array; mime: string } | undefined;
            if (body.body !== null && typeof body.body !== 'string') {
                const reference = ArtifactBlobReferenceV1Schema.parse(body.body);
                const blob = share.content.blob;
                if (!blob || blob.blobId !== reference.blobId || (share.encryptionMode === 'plain') !== (blob.content.t === 'plain')) throw new Error('Artifact blob mode mismatch');
                let bytes: Uint8Array;
                if (blob.content.t === 'plain') bytes = decodeBase64(blob.content.v);
                else {
                    const parts = readSessionDataKeyBundleV0(decodeBase64(blob.content.c));
                    if (parts.status !== 'ready' || !key) throw new Error('Artifact blob unavailable');
                    bytes = await openAesGcmPayloadWebCrypto(parts.payload, key);
                }
                const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new Uint8Array(bytes)));
                const hash = [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('');
                if (bytes.byteLength !== reference.sizeBytes || hash !== reference.sha256) throw new Error('Artifact blob integrity mismatch');
                if (isArtifactHtmlHeaderV1(header)) html = artifactHtmlBundleFromBodyV1(bytes, reference.mime, 'stored');
                else binary = { bytes, mime: reference.mime };
            } else if (isArtifactHtmlHeaderV1(header)) {
                if (typeof body.body !== 'string') return { status: 'invalid_content' };
                html = artifactHtmlBundleFromBodyV1(body.body, typeof header.mime === 'string' ? header.mime : 'text/html', 'stored');
            }
            const text = typeof body.body === 'string' ? body.body : '';
            const title = readWorkflowDefinitionTitleV1(header) ?? (typeof header.title === 'string' ? header.title : 'Shared Artifact');
            const albumFacts = header.kind === DESIGN_PREVIEW_ARTIFACT_KIND_V1 ? {
                ...(typeof header.reviewQuestion === 'string' ? { reviewQuestion: header.reviewQuestion } : {}),
                ...(typeof header.sharerName === 'string' ? { sharerName: header.sharerName } : {}),
            } : {};
            return { status: "ready", title, ...artifactAccess, ...albumFacts,
                text, ...(typeof header.mime === 'string' ? { mime: header.mime } : {}), ...(html ? { html } : {}), ...(binary ? { binary } : {}),
                ...(typeof header.kind === 'string' && !html ? { artifact: { kind: header.kind, header,
                    body: binary ? { kind: 'binary', ...binary } : typeof body.body === 'string' ? { kind: 'text', text } : null } } : {}),
                nextBeforeSeq: null, messagesAccessToken: null };
        }
        const messages = await Promise.all(share.content.messages.map(async (message): Promise<PublicSessionOpenedMessage> => {
            if ((share.encryptionMode === 'plain') !== (message.content.t === 'plain')) throw new Error('Content mode mismatch');
            const raw = message.content.t === 'plain' ? message.content.v : await open(message.content.c);
            const reference = message.surfaceItemReference ?? null;
            const references = readSessionTranscriptSurfaceItemReferencesV1(reference);
            const loadVisual = references && share.messagesAccessToken ? async (referenceIndex?: number, signal?: AbortSignal): Promise<PublicSessionVisualResult> => {
                const index = referenceIndex ?? 0;
                const selected = references[index];
                if (!Number.isInteger(index) || index < 0 || !selected) return { status: 'unavailable' };
                const visualUrl = new URL(`/v1/public-shares/${encodeURIComponent(lookupId)}/visual/${encodeURIComponent(message.id)}`, input.location.origin);
                if (referenceIndex !== undefined) visualUrl.searchParams.set('referenceIndex', String(index));
                if (input.consent) visualUrl.searchParams.set('consent', 'true');
                let response: Response;
                try { response = await input.fetch(visualUrl.toString(), { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
                    headers: { 'x-public-share-messages-access-token': share.messagesAccessToken! }, ...(signal ? { signal } : {}) }); }
                catch { return { status: 'network_error' }; }
                if (response.status === 429) return { status: 'rate_limited' };
                if (!response.ok) return { status: isPublicShareNetworkFailure(response.status) ? 'network_error' : 'unavailable' };
                const body = await readPublicShareResponseBody(response);
                if (body.status !== "ready") return body;
                try {
                    const visual = StoredContentPublicShareVisualReadResponseV1Schema.parse(body.value);
                    if (visual.messageId !== message.id || visual.encryptionMode !== share.encryptionMode
                        || visual.reference.itemId !== selected.itemId || visual.reference.itemRevision !== selected.itemRevision
                        || visual.reference.sourceAddress.serverId !== selected.sourceAddress.serverId
                        || visual.reference.sourceAddress.sessionId !== selected.sourceAddress.sessionId
                        || ('sourceItemId' in selected && (!('sourceItemId' in visual.reference)
                            || visual.reference.sourceItemId !== selected.sourceItemId
                            || visual.reference.sourceItemRevision !== selected.sourceItemRevision))) return { status: 'invalid_content' };
                    const content = visual.record.content;
                    const value = content.t === 'plain' ? content.v : await open(content.c);
                    const item = SessionSurfaceItemV1StoredSchema.parse(value);
                    if (!isSessionSurfaceItemIdentityCorrespondingV1(selected.itemId, item)) return { status: 'invalid_content' };
                    if (item.destination !== 'transcript' && item.destination !== 'both') return { status: 'unavailable' };
                    return { status: 'ready', item, networkOff: visual.networkOff };
                } catch { return { status: 'invalid_content' }; }
            } : undefined;
            const pictureMeta = share.encryptionMode === 'plain' && share.messagesAccessToken ? publicUserPictureMeta.safeParse(raw).data : undefined;
            const pictures = pictureMeta?.meta[HOME_PICTURE_UPLOAD_IDS_META_KEY].map((id): PublicSessionPicture => async signal => {
                const url = new URL(`/v1/public-shares/${encodeURIComponent(lookupId)}/pictures/${encodeURIComponent(message.id)}/${encodeURIComponent(id)}`, input.location.origin);
                if (input.consent) url.searchParams.set('consent', 'true');
                try {
                    const response = await input.fetch(url.toString(), { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
                        cache: 'no-store', headers: { 'x-public-share-messages-access-token': share.messagesAccessToken! }, signal });
                    const mimeType = response.headers.get('content-type');
                    return response.ok && SESSION_MEDIA_IMAGE_MIME_TYPES_V1.some(type => type === mimeType) ? await response.blob() : null;
                } catch { return null; }
            });
            return { id: message.id, publishedSessionId: share.subject.id, seq: message.seq, localId: message.localId ?? null, createdAt: message.createdAt,
                raw, reference, ...(pictures ? { pictures } : {}), ...(message.messageRole ? { messageRole: message.messageRole } : {}), ...(loadVisual ? { loadVisual } : {}) };
        }));
        messages.sort((a, b) => a.seq - b.seq);
        let cachedText: string | undefined;
        return {
            status: "ready",
            title: "Shared Session",
            encrypted: share.encryptionMode === 'e2ee',
            messages,
            get text() { return (cachedText ??= readPublicSessionTranscriptText(messages)); },
            nextBeforeSeq: share.content.hasMore ? share.content.nextBeforeSeq : null,
            messagesAccessToken: share.messagesAccessToken ?? null,
        };
    } catch { return { status: "invalid_content" }; }
}

const binaryObjectUrls = new WeakMap<HTMLElement, string>();
const artifactPresentations = new WeakMap<HTMLElement, { controller: AbortController; dispose?: () => void }>();
const widgetPresentations = new WeakMap<HTMLElement, { active: boolean; dispose?: () => void }>();
type SessionVisualRow = { body: HTMLElement; source: PublicSessionOpenedMessage; referenceIndex: number;
    loading: boolean; loaded: boolean; visible: boolean; result?: PublicSessionVisualResult;
    request?: AbortController; dispose?: () => void; observer?: IntersectionObserver };
type MountedTranscriptMessage =
    | { kind: 'user-text' | 'agent-text'; source: string; thinking: boolean }
    | { kind: 'tool-call'; title: string; status: ToolStatusIndicatorKind }
    | { kind: 'agent-event'; heading: string | null; text: string | null };
type SessionMessageRow = { element: HTMLElement; body: HTMLElement; visuals: Map<string, SessionVisualRow>;
    transcript?: MountedTranscriptMessage; disposePictures?: () => void };
type SessionPresentation = { active: boolean; rows: Map<string, SessionMessageRow> };
const sessionPresentations = new WeakMap<HTMLElement, SessionPresentation>();

/** A public copy has no installed-plugin runtime or authenticated Resource/Action bridge. */
async function mountPublicWidgetDefinition(root: HTMLElement, definition: WidgetDefinitionV1, options: Readonly<{
    networkOff?: boolean; networkOverride?: UiSurfaceNetworkRequestV1;
}> = {}): Promise<() => void> {
    if (!isWidgetDefinitionPubliclyRenderableV1(definition)) {
        root.setAttribute('data-public-widget-state', 'unavailable');
        root.textContent = 'This live widget needs an available viewer connection in Happier. The author’s credentials are never used by this public link.';
        return () => root.replaceChildren();
    }
    if (definition.body.kind === 'html') {
        renderArtifactHtmlViewer(root, definition.body.source, definition.name, {
            requestedCapabilities: {
                ...(options.networkOverride ?? readWidgetDefinitionNetworkOverrideV1(definition) ?? { network: 'none' }),
                resources: definition.body.requestedCapabilities?.resources ?? definition.body.source.requestedCapabilities?.resources,
            },
            networkOff: options.networkOff,
        });
        return () => root.replaceChildren();
    }
    const { mountPublicSessionDeclarative } = await import('./publicDeclarativeViewer');
    root.replaceChildren();
    return mountPublicSessionDeclarative(root, definition.body.document);
}

/** Release opened bytes when their DOM presentation is replaced or the link changes. */
export function disposePublicShareViewerContent(root: HTMLElement): void {
    const artifact = artifactPresentations.get(root);
    if (artifact) {
        artifactPresentations.delete(root);
        artifact.controller.abort();
        artifact.dispose?.();
    }
    const widget = widgetPresentations.get(root);
    if (widget) {
        widget.active = false;
        widget.dispose?.();
        widgetPresentations.delete(root);
    }
    const url = binaryObjectUrls.get(root);
    if (url) URL.revokeObjectURL(url);
    binaryObjectUrls.delete(root);
    const presentation = sessionPresentations.get(root);
    if (presentation) {
        presentation.active = false;
        for (const row of presentation.rows.values()) {
            row.disposePictures?.();
            for (const visual of row.visuals.values()) {
                visual.observer?.disconnect(); visual.request?.abort(); visual.dispose?.();
            }
        }
        sessionPresentations.delete(root);
    }
}

const toolStatusLabels: Readonly<Record<ToolStatusIndicatorKind, string>> = {
    permission_blocked: 'Permission denied', permission_pending: 'Waiting for permission',
    running: 'Running', completed: 'Completed', stopped: 'Stopped', error: 'Failed', none: 'Unavailable',
};

function renderTranscriptMessage(document: Document, message: Message, renderText: PublicShareViewerRenderOptions['renderText'],
    row: SessionMessageRow): void {
    const { element, body, transcript: mounted } = row;
    const show = (next: MountedTranscriptMessage, ...nodes: HTMLElement[]): void => {
        row.transcript = next;
        element.setAttribute('data-message-kind', next.kind);
        element.hidden = next.kind === 'agent-event' && next.heading === null;
        if (next.kind === 'tool-call') element.setAttribute('data-tool-status', next.status);
        else if (mounted?.kind === 'tool-call') element.removeAttribute('data-tool-status');
        // Keep the transcript row and any attached visuals mounted.
        for (const child of Array.from(element.childNodes)) {
            if (child === body) break;
            element.removeChild(child);
        }
        for (const node of nodes) element.insertBefore(node, body);
    };
    if (message.kind === 'user-text' || message.kind === 'agent-text') {
        const source = readPublicMessageText(message);
        const thinking = message.kind === 'agent-text' && message.isThinking === true;
        if (mounted?.kind === message.kind && mounted.source === source && mounted.thinking === thinking) return;
        const next = { kind: message.kind, source, thinking };
        const text = renderOpenedText(document, projectInlineReferenceLabelsV1(source), renderText);
        if (thinking) {
            // Folded as in the app, so a reader never takes a draft thought for the reply.
            const details = mounted?.kind === 'agent-text' && mounted.thinking ? element.firstElementChild : null;
            if (details) {
                details.removeChild(details.childNodes[1]!);
                details.append(text);
                row.transcript = next;
                return;
            }
            const disclosure = document.createElement('details');
            const summary = document.createElement('summary');
            summary.textContent = 'Thinking';
            disclosure.append(summary, text);
            show(next, disclosure);
            return;
        }
        // The link carries an attachment's name, never its content, so the reader is told.
        const attachments = scanInlineReferenceTokensV1(source)
            .filter(token => token.ref.startsWith(`${INLINE_REFERENCE_ATTACHMENT_SCHEME_V1}:`)).length;
        if (!attachments) { show(next, text); return; }
        const note = document.createElement('p');
        note.setAttribute('data-public-attachment-note', '');
        note.textContent = attachments === 1 ? 'Attachment not included in this link' : 'Attachments not included in this link';
        show(next, text, note);
        return;
    }
    if (message.kind === 'tool-call') {
        const tool = normalizeToolCallForRendering(message.tool);
        const { title, statusKind } = resolveToolRowPresentation(tool);
        if (mounted?.kind === 'tool-call' && mounted.title === title && mounted.status === statusKind) return;
        const heading = document.createElement('h2');
        heading.textContent = title;
        const status = document.createElement('p');
        status.textContent = toolStatusLabels[statusKind];
        show({ kind: message.kind, title, status: statusKind }, heading, status);
        return;
    }
    const { heading, text } = readTranscriptEventWords(message.event) ?? { heading: null, text: null };
    if (mounted?.kind === message.kind && mounted.heading === heading && mounted.text === text) return;
    const nodes: HTMLElement[] = [];
    if (heading !== null) {
        const title = document.createElement('h2');
        title.textContent = heading;
        nodes.push(title);
    }
    if (text !== null) nodes.push(renderOpenedText(document, projectInlineReferenceLabelsV1(text), renderText));
    show({ kind: message.kind, heading, text }, ...nodes);
}

function sessionRowKey(messageId: string, blockIndex = 0): string {
    return JSON.stringify([messageId, blockIndex]);
}

function renderSessionPictures(row: SessionMessageRow, pictures: readonly PublicSessionPicture[]): void {
    if (row.disposePictures) return;
    const document = row.element.ownerDocument;
    const group = document.createElement('div');
    const request = new AbortController();
    const urls: string[] = [];
    const open = async (picture: PublicSessionPicture, slot: HTMLElement) => {
        const blob = await picture(request.signal);
        if (request.signal.aborted) return;
        if (!blob) {
            const unavailable = document.createElement('p');
            unavailable.textContent = 'This picture could not be opened.';
            slot.append(unavailable);
            return;
        }
        const image = document.createElement('img');
        const url = URL.createObjectURL(blob);
        urls.push(url);
        image.src = url;
        image.alt = 'Attached picture';
        image.style.cssText = 'display:block;max-width:min(100%,32rem);max-height:24rem;object-fit:contain';
        slot.append(image);
    };
    const load = () => {
        if (group.childElementCount > 0 || request.signal.aborted) return;
        for (const picture of pictures) {
            const slot = document.createElement('div');
            group.append(slot);
            void open(picture, slot);
        }
    };
    const observer = typeof globalThis.IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return;
        observer?.disconnect();
        load();
    }) : null;
    row.element.append(group);
    if (observer) observer.observe(row.element);
    else load();
    row.disposePictures = () => {
        observer?.disconnect();
        request.abort();
        for (const url of urls) URL.revokeObjectURL(url);
        row.element.removeChild(group);
        row.disposePictures = undefined;
    };
}

function renderSessionMessages(root: HTMLElement, messages: readonly PublicSessionOpenedMessage[], head: HTMLElement, action: (() => void) | undefined,
    options: PublicShareViewerRenderOptions): void {
    const document = root.ownerDocument;
    let presentation = sessionPresentations.get(root);
    if (!presentation) { presentation = { active: true, rows: new Map() }; sessionPresentations.set(root, presentation); }
    const current = presentation;
    const visible = readPublicSessionVisualMessages(messages);
    const rowFor = (messageId: string, blockIndex?: number): SessionMessageRow => {
        const key = sessionRowKey(messageId, blockIndex);
        let row = current.rows.get(key);
        if (!row) {
            const element = document.createElement('section');
            element.setAttribute('data-message-id', messageId);
            const body = document.createElement('div');
            body.setAttribute('aria-live', 'polite');
            element.append(body);
            row = { element, body, visuals: new Map() };
            current.rows.set(key, row);
        }
        return row;
    };
    const rowsByElement = new Map<HTMLElement, TranscriptOrderFields>();
    for (const message of readPublishedSessionTranscript(messages).messages) {
        const row = rowFor(message.realID ?? message.id, message.transcriptBlockIndex);
        renderTranscriptMessage(document, message, options.renderText, row);
        rowsByElement.set(row.element, message);
    }
    for (const message of messages) {
        const visuals = visible.get(message.id);
        if (message.pictures?.length) {
            const row = rowFor(message.id);
            if (!rowsByElement.has(row.element)) rowsByElement.set(row.element, { ...message, transcriptBlockIndex: 0 });
            renderSessionPictures(row, message.pictures);
        }
        if (!visuals?.length) continue;
        // A stored message's visuals share its first block's slot, including when it renders no transcript blocks.
        const row = rowFor(message.id);
        if (!rowsByElement.has(row.element)) rowsByElement.set(row.element, { ...message, transcriptBlockIndex: 0 });
        for (const visual of visuals) {
            const key = visual.status === 'available' ? `available:${visual.referenceIndex}` : `not_copied:${visual.sourceKey}`;
            let saved = row.visuals.get(key);
            if (!saved) {
                const body = row.visuals.size === 0 ? row.body : document.createElement('div');
                body.setAttribute('aria-live', 'polite');
                if (row.visuals.size > 0) row.element.append(body);
                saved = { body, source: message, referenceIndex: visual.status === 'available' ? visual.referenceIndex : 0,
                    loading: false, loaded: false, visible: typeof globalThis.IntersectionObserver !== 'function' };
                row.visuals.set(key, saved);
            }
            const target = saved;
            if (visual.status === 'not_copied') {
                target.body.setAttribute('data-public-visual-state', 'not_copied');
                target.body.textContent = 'This visual was not copied into this shared Session.';
            }
            if (visual.status === 'available' && !target.observer && !target.loaded && !target.loading && target.body.childNodes.length === 0) {
                const releaseBody = (): void => {
                    const height = target.body.getBoundingClientRect().height;
                    if (height > 0) target.body.style.minHeight = `${height}px`;
                    target.request?.abort();
                    target.request = undefined;
                    target.dispose?.();
                    target.dispose = undefined;
                    target.loading = false;
                    target.loaded = false;
                    target.body.replaceChildren();
                };
                const open = async (): Promise<void> => {
                    if (target.loading || target.loaded || !target.visible || !current.active || !target.source.loadVisual) return;
                    const request = new AbortController();
                    target.request = request;
                    const isRequested = () => current.active && target.visible && target.request === request && !request.signal.aborted;
                    target.loading = true;
                    target.body.replaceChildren();
                    target.body.textContent = 'Opening visual…';
                    const result = target.result ?? await target.source.loadVisual(target.referenceIndex, request.signal);
                    if (!isRequested()) return;
                    target.result = result;
                    target.loading = false;
                    target.loaded = true;
                    if (result.status !== 'ready') {
                        const copy = {
                            network_error: 'This visual could not be reached.',
                            rate_limited: RATE_LIMITED_COPY,
                            invalid_content: 'This visual could not be opened.',
                            unavailable: 'This visual is no longer available in this shared Session.',
                        };
                        target.body.textContent = copy[result.status];
                        if (result.status === 'network_error' || result.status === 'rate_limited') offerOpen('Try again', true);
                        return;
                    }
                    const { item } = result;
                    const heading = document.createElement('h2');
                    heading.textContent = item.title;
                    const surface = document.createElement('div');
                    target.body.replaceChildren(heading, surface);
                    if (item.snapshot) {
                        const provenance = document.createElement('p');
                        provenance.textContent = `Snapshot · As of ${item.snapshot.asOf}${item.snapshot.provenance.length ? ' · ' + item.snapshot.provenance.map(entry => entry.label).join(' · ') : ''}`;
                        target.body.append(provenance);
                    }
                    if (item.source.kind === 'declarative') {
                        try {
                            const { mountPublicSessionDeclarative } = await import('./publicDeclarativeViewer');
                            if (isRequested()) target.dispose = mountPublicSessionDeclarative(surface, item.source.document);
                        } catch { if (isRequested()) surface.textContent = 'This visual could not be displayed.'; }
                    } else if (item.source.kind === 'hostedHtml') {
                        try { renderArtifactHtmlViewer(surface, item.source.source, item.title, {
                            requestedCapabilities: item.source.requestedCapabilities ?? { network: 'none' },
                            networkOff: result.networkOff,
                        }); }
                        catch { surface.textContent = 'This HTML visual could not be displayed.'; }
                    } else if (item.source.kind === 'widget' && item.source.instance.definition.kind === 'inline') {
                        try {
                            const dispose = await mountPublicWidgetDefinition(surface, item.source.instance.definition.definition, {
                                networkOff: result.networkOff, networkOverride: item.source.instance.networkOverride,
                            });
                            if (isRequested()) target.dispose = dispose;
                            else dispose();
                        } catch { if (isRequested()) surface.textContent = 'This visual could not be displayed.'; }
                    } else {
                        surface.textContent = item.source.kind === 'widget'
                            ? 'This live widget needs an available viewer connection in Happier. The author’s credentials are never used by this public link.'
                            : 'This walkthrough requires the Session’s Changed files view in Happier.';
                    }
                };
                const offerOpen = (label: string, retry = false): void => {
                    const button = document.createElement('button');
                    button.type = 'button'; button.textContent = label;
                    button.setAttribute('aria-label', `${label} attached to message ${message.seq}`);
                    button.addEventListener('click', () => {
                        target.visible = true;
                        if (retry) { target.result = undefined; target.loaded = false; }
                        void open();
                    }, { once: true });
                    target.body.append(button);
                };
                offerOpen('Open visual');
                if (typeof globalThis.IntersectionObserver === 'function') {
                    target.observer = new IntersectionObserver(entries => {
                        const next = entries.some(entry => entry.isIntersecting);
                        if (target.visible === next) return;
                        target.visible = next;
                        if (next) void open();
                        else releaseBody();
                    });
                    target.observer.observe(target.body);
                }
            }
        }
    }
    const elements = [...rowsByElement.entries()]
        .sort(([, left], [, right]) => compareTranscriptMessagesOldestFirst(left, right))
        .map(([element]) => element);
    const children = [head, ...elements];
    if (elements.length === 0 && !action) {
        const empty = document.createElement('section');
        const note = document.createElement('p');
        note.textContent = 'No messages yet';
        empty.append(note);
        children.push(empty);
    }
    if (action) {
        const button = document.createElement('button');
        button.type = 'button'; button.textContent = 'Load earlier messages';
        button.addEventListener('click', action);
        children.push(button);
    }
    if (options.newerMessagesControl) children.push(options.newerMessagesControl);
    const retained = new Set<Node>(children);
    for (const row of current.rows.values()) if (!retained.has(row.element)) row.disposePictures?.();
    for (const child of Array.from(root.childNodes)) {
        if (!retained.has(child)) root.removeChild(child);
    }
    for (const [index, child] of children.entries()) {
        const next = root.childNodes[index];
        if (next !== child) root.insertBefore(child, next ?? null);
    }
}

export type PublicShareReviewResume = Readonly<{
    admission: PublicShareViewerReview;
    draft: PublicShareReviewDraft;
    afterConsent: ReturnType<typeof createPublicShareReviewClient>['afterConsent'];
}>;

export interface PublicShareViewerRenderOptions {
    delivery?: 'main-origin' | 'isolated-origin';
    newerMessagesControl?: HTMLElement;
    /** Where this Home's app opens, for a viewer that can hand its content over. */
    appUrl?: string;
    /** Opened text as escaped reading HTML, as the app presents it; absent, it shows as written. */
    renderText?: (text: string, document?: Readonly<{ title: string; mime: unknown }>) => string;
    loadArtifactViewer?: (kind: string) => Promise<ArtifactReadOnlyViewerV1> | undefined;
    /** The browser services guest comments use; absent, a link's comments are not offered. */
    review?: Readonly<{ fetch: typeof fetch; origin: string; homeCommunitySourceId?: string; buildCatalogServiceUrl?: string;
        storage: Pick<Storage, 'getItem' | 'setItem'> | null;
        randomBytes: (length: number) => Uint8Array;
        resume?: PublicShareReviewResume;
        onConsentRequired?: (resume: Promise<PublicShareReviewResume>) => void }>;
}

type PublicPageBox = Extract<PublicPageBodyV1['sections'][number], { kind: 'layout' }>['boxes'][number];

/** Opened text in the reading column. */
function renderOpenedText(document: Document, text: string, renderText: PublicShareViewerRenderOptions['renderText'],
    source?: Readonly<{ title: string; mime: unknown }>): HTMLElement {
    const element = document.createElement(renderText ? 'div' : 'pre');
    if (renderText) {
        element.setAttribute('data-public-share-prose', '');
        element.innerHTML = renderText(text, source);
    } else {
        element.textContent = text;
    }
    return element;
}

/** A Board's boxes in its own columns, each under the last one above it. Without every place, or with more columns than fit, reading order. */
function arrangePublicPageBoxes(boxes: readonly PublicPageBox[]): readonly Readonly<{ title: string; column: string; row: string }>[] {
    const stride = BOARD_CANVAS_METRICS.cardWidthPx + BOARD_CANVAS_METRICS.gapPx;
    const sized = boxes.map(({ title, size, position }) => {
        const { columnSpan = 1, rowSpan = 1 } = getWidgetSizeFootprintV1('workBoard', size) ?? {};
        return { title: title?.trim() || 'Widget', columnSpan, rowSpan, position,
            left: position ? Math.max(0, Math.round(position.x / stride)) : 0 };
    });
    // Columns that held only work are not on this page, so they leave no gap.
    const columns = [...new Set(sized.flatMap(box => Array.from({ length: box.columnSpan }, (_, offset) => box.left + offset)))].sort((a, b) => a - b);
    if (sized.some(box => !box.position) || columns.length > 4) {
        return sized.map(box => ({ title: box.title, column: `span ${box.columnSpan}`, row: `span ${box.rowSpan}` }));
    }
    const filled = columns.map(() => 0);
    return sized.sort((a, b) => a.position!.y - b.position!.y || a.left - b.left).map(box => {
        const column = columns.indexOf(box.left);
        const covered = filled.slice(column, column + box.columnSpan);
        const row = Math.max(...covered);
        filled.fill(row + box.rowSpan, column, column + box.columnSpan);
        return { title: box.title, column: `${column + 1} / span ${box.columnSpan}`, row: `${row + 1} / span ${box.rowSpan}` };
    });
}

/** A cleaned copy of anything without a picture of its own: what it is, since when, then only the sections that hold something. */
function renderPublicPage(document: Document, page: PublicPageBodyV1, renderText: PublicShareViewerRenderOptions['renderText']): HTMLElement {
    const article = document.createElement('article');
    article.setAttribute('data-public-share-page', '');
    article.setAttribute('data-public-share-prose', '');
    const add = (parent: HTMLElement, tag: 'p' | 'h2' | 'ul' | 'li', text?: string) => {
        const element = document.createElement(tag);
        if (text !== undefined) element.textContent = text;
        parent.append(element);
        return element;
    };
    const lead = document.createElement('header');
    if (page.description?.trim()) add(lead, 'p', page.description);
    const date = new Date(page.sharedAtMs);
    if (Number.isFinite(date.getTime())) {
        const time = document.createElement('time');
        time.dateTime = date.toISOString();
        // The sentence is English, so its date is too.
        time.textContent = date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
        const note = add(lead, 'p');
        note.setAttribute('data-public-share-copy-note', '');
        note.append('A copy from ', time, ". It doesn't change when the original does.");
    }
    article.append(lead);
    for (const section of page.sections) {
        switch (section.kind) {
            case 'text':
                if (section.markdown.trim()) article.append(renderOpenedText(document, section.markdown, renderText, { title: page.title, mime: 'text/markdown' }));
                break;
            case 'facts': {
                const rows = section.rows.filter(row => row.value.trim());
                if (rows.length === 0) break;
                if (section.title) add(article, 'h2', section.title);
                let list: HTMLElement | undefined;
                for (const row of rows) {
                    if (row.label === 'summary') {
                        add(article, 'p', row.value);
                        list = undefined;
                    } else add(list ??= add(article, 'ul'), 'li', row.value);
                }
                break;
            }
            case 'names': {
                if (section.names.length === 0) break;
                add(article, 'h2', 'Other files');
                const list = add(article, 'ul');
                list.setAttribute('data-public-share-files', '');
                for (const name of section.names) add(list, 'li', name);
                break;
            }
            case 'layout': {
                if (section.boxes.length === 0) break;
                const list = add(article, 'ul');
                list.setAttribute('data-public-share-board', '');
                for (const { title, column, row } of arrangePublicPageBoxes(section.boxes)) {
                    add(list, 'li', title).style.cssText = `--column:${column};--row:${row}`;
                }
                add(article, 'p', "Live content isn't shown here.").setAttribute('data-public-share-copy-note', '');
                break;
            }
        }
    }
    return article;
}

type PublicShareHeader = Readonly<{ head: HTMLElement; slot: HTMLElement; describe: (kind?: string) => void }>;

function renderPublicShareHeader(document: Document, title: HTMLElement, result: Readonly<{ revision?: number; encrypted?: boolean; reviewQuestion?: string; sharerName?: string }>): PublicShareHeader {
    // One calm header: product, title and what it is, room for the viewer's one action, and an encryption line
    // only when this link really is end-to-end encrypted.
    const head = document.createElement('header');
    head.setAttribute('data-public-share-head', '');
    const brand = document.createElement('span');
    brand.setAttribute('data-public-share-brand', '');
    brand.textContent = 'Happier';
    const name = document.createElement('div');
    name.setAttribute('data-public-share-title', '');
    const subtitle = document.createElement('p');
    // Who asks, and what: only a set of photos shows them (`publicShareAlbumStyle`), every other page keeps its title.
    const { reviewQuestion, sharerName } = result;
    if (sharerName) {
        const from = document.createElement('p');
        from.setAttribute('data-public-share-from', '');
        const face = document.createElement('span');
        face.setAttribute('aria-hidden', 'true');
        face.textContent = ([...sharerName.trim()][0] ?? '').toUpperCase();
        const words = document.createElement('span');
        const who = document.createElement('strong');
        who.textContent = sharerName;
        words.append(who, reviewQuestion ? ' asks you' : ' shows you');
        from.append(face, words);
        name.append(from);
    }
    name.append(title);
    if (reviewQuestion) {
        const question = document.createElement('p');
        question.setAttribute('data-public-share-question', '');
        question.setAttribute('role', 'heading');
        question.setAttribute('aria-level', '1');
        question.textContent = reviewQuestion;
        name.append(question);
    }
    name.append(subtitle);
    const slot = document.createElement('div');
    slot.setAttribute('data-public-share-slot', '');
    head.append(brand, name, slot);
    if (result.encrypted) {
        const encryption = document.createElement('span');
        encryption.setAttribute('data-public-share-encryption', '');
        encryption.textContent = 'End-to-end encrypted';
        head.append(encryption);
    }
    const describe = (kind?: string) => {
        // A preview is its own frozen copy: the copy's number isn't the version its owner sees, so only its kind is named.
        subtitle.textContent = kind ?? (result.revision === undefined ? '' : `Revision ${result.revision}`);
    };
    describe();
    return { head, slot, describe };
}

function mountReviewPanel(
    root: HTMLElement,
    head: HTMLElement,
    surface: HTMLElement,
    encrypted: boolean,
    reviewed: PublicShareViewerReview,
    reviewOptions: NonNullable<PublicShareViewerRenderOptions['review']>,
    controller: AbortController,
    asked: Readonly<{ reviewQuestion?: string; sharerName?: string }>,
): ArtifactReadOnlyViewerInputV1['review'] {
    const document = root.ownerDocument;
    const layout = document.createElement('div');
    layout.setAttribute('data-public-share-review', '');
    const panel = document.createElement('aside');
    layout.append(surface, panel);
    root.replaceChildren(head, layout);
    const { resume, onConsentRequired, ...clientOptions } = reviewOptions;
    // Home omits the sealed review key while comments are off. Keep the prior
    // opening for this review so its prepared writes survive until reopening.
    const client = resume ? resume.afterConsent(
        reviewed.open.commentMode === 'off' ? resume.admission.open : reviewed.open, encrypted,
    ) : createPublicShareReviewClient({
        ...clientOptions,
        lookupId: reviewed.lookupId,
        guestSecret: reviewed.guestSecret,
        fragmentSecret: reviewed.fragmentSecret,
        consent: reviewed.consent,
        encrypted,
        review: reviewed.open,
    });
    return mountPublicShareReviewPanel(panel, {
        client,
        review: reviewed.open,
        draft: resume?.draft,
        onConsentRequired: draft => onConsentRequired?.(draft.then(settled => ({
            admission: resume?.admission ?? reviewed, draft: settled, afterConsent: client.afterConsent,
        }))),
        encrypted,
        storage: reviewOptions.storage,
        signal: controller.signal,
        asked,
    });
}

function appendOpenApp(slot: HTMLElement, appUrl: string | undefined, caption?: string): void {
    if (!appUrl) return;
    const open = slot.ownerDocument.createElement('a');
    open.href = appUrl;
    open.target = '_blank';
    open.rel = 'noopener noreferrer';
    open.textContent = 'Open Happier';
    if (caption) {
        slot.setAttribute('data-public-share-open-app-caption', '');
        const group = slot.ownerDocument.createElement('div');
        const note = slot.ownerDocument.createElement('div');
        note.textContent = caption;
        group.append(open, note);
        slot.append(group);
    } else slot.append(open);
}

function renderArtifactDownload(
    root: HTMLElement,
    binary: NonNullable<Extract<PublicShareViewerResult, { status: 'ready' }>['binary']>,
    title: string,
    delivery: PublicShareViewerRenderOptions['delivery'],
): HTMLElement[] {
    const document = root.ownerDocument;
    // Only inert browser-native formats receive their MIME. SVG, HTML and
    // other active documents are download-only, even if opened in a tab.
    const mime = binary.mime.toLowerCase();
    const image = /^(?:image\/(?:png|jpeg|gif|webp|avif|bmp))$/u.test(mime);
    const pdf = mime === 'application/pdf' && delivery === 'isolated-origin';
    const url = URL.createObjectURL(new Blob([new Uint8Array(binary.bytes)], { type: image || pdf ? mime : 'application/octet-stream' }));
    binaryObjectUrls.set(root, url);
    const download = document.createElement('a');
    download.href = url;
    download.download = title;
    download.textContent = 'Download file';
    let bodyNodes: HTMLElement[];
    if (image) {
        const preview = document.createElement('img');
        preview.src = url;
        preview.alt = title;
        preview.style.cssText = 'max-width:100%;height:auto';
        bodyNodes = [preview, download];
    } else if (pdf) {
        const preview = document.createElement('object');
        preview.type = 'application/pdf';
        preview.data = url;
        preview.setAttribute('aria-label', title);
        preview.style.cssText = 'width:100%;height:80vh';
        preview.textContent = 'Download this PDF to open it if your browser cannot preview it.';
        bodyNodes = [preview, download];
    } else {
        const notice = document.createElement('p');
        notice.textContent = 'Download this file to open it.';
        bodyNodes = [notice, download];
    }
    return bodyNodes;
}

export function renderPublicShareViewer(root: HTMLElement, result: PublicShareViewerResult, action?: () => void, options: PublicShareViewerRenderOptions = {}): void {
    if (result.status !== 'ready' || !result.messages) disposePublicShareViewerContent(root);
    const document = root.ownerDocument;
    const title = document.createElement("h1");
    let content: HTMLElement;
    if (result.status === "ready") {
        title.textContent = result.title;
        if (result.messages) {
            const { head, slot } = renderPublicShareHeader(document, title, result);
            appendOpenApp(slot, options.appUrl, 'The shared Session stays open in this tab.');
            renderSessionMessages(root, result.messages, head, action, options);
            return;
        }
        // Guest comments sit beside any Artifact surface (a sheet under it on phones) while the owner keeps them on.
        const { review: reviewed } = result;
        const { review: reviewOptions } = options;
        const resume = reviewOptions?.resume;
        const matchingResume = resume && reviewed
            && resume.admission.lookupId === reviewed.lookupId
            && resume.admission.fragmentSecret === reviewed.fragmentSecret
            && resume.admission.guestSecret === reviewed.guestSecret ? resume : undefined;
        const mountReviewedSurface = reviewed && reviewOptions && (reviewed.open.commentMode !== 'off' || matchingResume) ? (surface: HTMLElement) => {
            surface.setAttribute('data-artifact-viewer', '');
            const controller = new AbortController();
            const presentation: { controller: AbortController; dispose?: () => void } = { controller };
            artifactPresentations.set(root, presentation);
            const header = renderPublicShareHeader(document, title, result);
            const review = mountReviewPanel(root, header.head, surface, result.encrypted === true, reviewed,
                { ...reviewOptions, resume: matchingResume }, controller, result);
            return { controller, presentation, header, review };
        } : undefined;
        const renderText = () => result.publicPage ? renderPublicPage(document, result.publicPage, options.renderText) : result.text
            ? renderOpenedText(document, result.text, options.renderText, { title: result.title, mime: result.mime })
            : Object.assign(document.createElement('p'), { textContent: 'This shared content is empty.' });
        const renderReviewedReading = (surface: HTMLElement, { controller, presentation, review }: ReturnType<NonNullable<typeof mountReviewedSurface>>) => {
            const reading = document.createElement('div');
            reading.setAttribute('data-public-share-reading', '');
            surface.replaceChildren(reading);
            if (result.binary) {
                reading.append(...renderArtifactDownload(root, result.binary, result.title, options.delivery));
                return;
            }
            const openedText = renderText();
            reading.append(openedText);
            const anchors = createMarkdownReviewAnchorsV1(openedText, {
                onPick: review?.pick ? (anchor, label) => review.pick?.(anchor, label) : undefined,
                signal: controller.signal,
            });
            review?.connect(anchors);
            const unobserve = review?.observePins(pins => {
                if (!pins.some(pin => pin.selected)) anchors.clearHighlight();
            });
            presentation.dispose = () => {
                unobserve?.();
                anchors.dispose();
            };
        };
        if (result.widgetDefinition) {
            const definition = result.widgetDefinition;
            const surface = document.createElement('div');
            if (mountReviewedSurface) mountReviewedSurface(surface);
            else root.replaceChildren(title, surface);
            const presentation: { active: boolean; dispose?: () => void } = { active: true };
            widgetPresentations.set(root, presentation);
            surface.textContent = 'Opening visual…';
            void mountPublicWidgetDefinition(surface, definition, { networkOff: result.networkOff }).then(dispose => {
                if (presentation.active) presentation.dispose = dispose;
                else dispose();
            }).catch(() => { if (presentation.active) surface.textContent = 'This visual could not be displayed.'; });
            return;
        }
        if (result.html) {
            if (mountReviewedSurface) {
                const surface = document.createElement('div');
                try { renderArtifactHtmlViewer(surface, result.html, result.title, { networkOff: result.networkOff }); }
                catch { renderPublicShareViewer(root, { status: 'invalid_content' }); return; }
                mountReviewedSurface(surface);
                return;
            }
            try { renderArtifactHtmlViewer(root, result.html, result.title, { networkOff: result.networkOff }); }
            catch { renderPublicShareViewer(root, { status: 'invalid_content' }); }
            return;
        }
        if (result.artifact) {
            const { kind, header, body } = result.artifact;
            if (kind === PUBLIC_PAGE_ARTIFACT_KIND_V1) {
                renderPublicShareViewer(root, { status: 'unavailable' }, undefined, options);
                return;
            }
            const viewer = options.loadArtifactViewer?.(kind);
            if (viewer) {
                const surface = document.createElement('div');
                surface.setAttribute('data-artifact-viewer', '');
                const opening = document.createElement('p');
                opening.setAttribute('data-public-share-opening', '');
                opening.textContent = 'Opening preview…';
                surface.append(opening);
                const mounted = mountReviewedSurface?.(surface);
                const controller = mounted?.controller ?? new AbortController();
                const presentation: { controller: AbortController; dispose?: () => void } = mounted?.presentation ?? { controller };
                const pageHeader = mounted?.header ?? renderPublicShareHeader(document, title, result);
                if (!mounted) {
                    artifactPresentations.set(root, presentation);
                    root.replaceChildren(pageHeader.head, surface);
                }
                // A failed per-kind mount can abort its listeners while the review remains active.
                const viewerController = mounted ? new AbortController() : controller;
                if (mounted) controller.signal.addEventListener('abort', () => viewerController.abort(),
                    { once: true, signal: viewerController.signal });
                const fallback = () => {
                    if (controller.signal.aborted) return;
                    if (!mounted) {
                        renderPublicShareViewer(root, result, action, { ...options, loadArtifactViewer: undefined });
                        return;
                    }
                    viewerController.abort();
                    pageHeader.describe();
                    pageHeader.slot.replaceChildren();
                    renderReviewedReading(surface, mounted);
                };
                void viewer.then(module => {
                    if (controller.signal.aborted) return;
                    pageHeader.describe(module.label);
                    surface.replaceChildren();
                    const dispose = module.mount(surface, { title: result.title, header, body,
                        networkOff: result.networkOff ?? false, signal: viewerController.signal, ...(mounted ? { review: mounted.review } : {}),
                        page: { headerSlot: pageHeader.slot, ...(options.appUrl ? { appUrl: options.appUrl } : {}) } });
                    if (dispose) presentation.dispose = dispose;
                    else fallback();
                }).catch(fallback);
                return;
            }
        }
        if (mountReviewedSurface) {
            const surface = document.createElement('div');
            renderReviewedReading(surface, mountReviewedSurface(surface));
            return;
        }
        if (result.binary) {
            root.replaceChildren(title, ...renderArtifactDownload(root, result.binary, result.title, options.delivery));
            return;
        }
        content = renderText();
    } else {
        title.textContent = "Shared content";
        const copy = {
            invalid_link: "This link is incomplete or its key is incorrect. Ask the owner for the full link.",
            unavailable: `${PUBLIC_SHARE_UNAVAILABLE_COPY} Ask the owner for a new one.`,
            invalid_content: "This content could not be opened. Ask the owner for a new link.",
            consent_required: "Opening this link records a visit with the owner. Continue to view the shared content.",
            network_error: "The shared content could not be reached. Try again.",
            rate_limited: RATE_LIMITED_COPY,
            metadata_privacy_upgrade_required: "This link is being updated by its owner. Ask them to open Happier, then try this link again.",
        };
        content = document.createElement('p');
        content.textContent = copy[result.status];
    }
    root.replaceChildren(title, content);
    if (action) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = result.status === "consent_required" ? "Continue" : result.status === "ready" ? "Load earlier messages" : "Try again";
        button.addEventListener("click", action, { once: true });
        root.append(button);
    } else if (result.status !== 'ready') {
        const slot = document.createElement('div');
        slot.setAttribute('data-public-share-slot', '');
        appendOpenApp(slot, options.appUrl);
        root.append(slot);
    }
}
