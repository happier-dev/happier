/// <reference lib="dom" />

import { disposePublicShareViewerContent, loadPublicShareViewerContent, renderPublicShareViewer, type PublicSessionOpenedMessage, type PublicShareViewerRenderOptions } from "./publicShareViewerClient";
import { readPublicShareGuestSecret } from "./publicShareReviewClient";
import { loadArtifactViewer } from 'happier:public-artifact-viewers';
import { renderPublicTextHtml } from '../../../../../../ui/sources/components/artifacts/publicTextHtml';

const root = document.getElementById("public-share-viewer");
if (root) {
    let storage: Storage | null = null;
    try { storage = globalThis.localStorage; } catch { /* Blocked storage: each visit is a new guest. */ }
    const randomBytes = (length: number) => globalThis.crypto.getRandomValues(new Uint8Array(length));
    // Only the trusted shell's origin owner can admit native inline PDF. Missing
    // or malformed delivery metadata keeps active files download-only.
    const renderOptions: PublicShareViewerRenderOptions = {
        delivery: root.getAttribute('data-public-share-delivery') === 'isolated-origin' ? 'isolated-origin' : 'main-origin',
        appUrl: root.getAttribute('data-public-share-app') ?? undefined,
        loadArtifactViewer,
        renderText: renderPublicTextHtml,
        review: { fetch: globalThis.fetch.bind(globalThis), origin: location.origin, storage, randomBytes },
    };
    const guestSecret = (lookupId: string) => readPublicShareGuestSecret(storage, lookupId, randomBytes);
    let consent = false;
    let text = "";
    let messages: readonly PublicSessionOpenedMessage[] = [];
    let token: string | null = null;
    let current: Extract<Awaited<ReturnType<typeof loadPublicShareViewerContent>>, { status: "ready" }> | null = null;
    const load = async (beforeSeq?: number): Promise<void> => {
        const fragment = location.hash;
        const result = await loadPublicShareViewerContent({ location, fetch: globalThis.fetch.bind(globalThis), consent, beforeSeq, messagesAccessToken: token, guestSecret });
        if (location.hash !== fragment) return;
        const canRetry = result.status === "network_error" || result.status === "rate_limited";
        if (result.status === "ready") {
            token = result.messagesAccessToken ?? token;
            if (result.messages) {
                const byId = new Map((beforeSeq === undefined ? [] : messages).map(message => [message.id, message]));
                for (const message of result.messages) byId.set(message.id, message);
                messages = [...byId.values()].sort((left, right) => left.seq - right.seq);
                current = {
                    status: result.status,
                    title: result.title,
                    encrypted: result.encrypted,
                    text: "",
                    messages,
                    nextBeforeSeq: result.nextBeforeSeq,
                    messagesAccessToken: result.messagesAccessToken,
                };
            } else {
                text = beforeSeq === undefined ? result.text : [result.text, text].filter(Boolean).join("\n\n");
                current = { ...result, text };
            }
            renderPublicShareViewer(root, current, result.nextBeforeSeq === null ? undefined : () => { void load(result.nextBeforeSeq!); }, renderOptions);
        } else if (canRetry && current && beforeSeq !== undefined) {
            renderPublicShareViewer(root, current, () => { void load(beforeSeq); }, renderOptions);
            const notice = root.ownerDocument.createElement("p");
            notice.textContent = result.status === "rate_limited"
                ? "Too many requests for earlier messages. Try again in a moment."
                : "Earlier messages could not be reached. Try again.";
            root.append(notice);
        } else {
            renderPublicShareViewer(root, result, result.status === "consent_required" ? () => { consent = true; void load(); }
                : canRetry ? () => { void load(beforeSeq); } : undefined, renderOptions);
        }
    };
    globalThis.addEventListener("hashchange", () => {
        disposePublicShareViewerContent(root);
        consent = false;
        text = "";
        messages = [];
        token = null;
        current = null;
        root.textContent = "Opening shared content…";
        void load();
    });
    void load();
}
