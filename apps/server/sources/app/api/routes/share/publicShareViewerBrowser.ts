/// <reference lib="dom" />

import { disposePublicShareViewerContent, loadPublicShareViewerContent, renderPublicShareViewer, type PublicSessionOpenedMessage, type PublicShareReviewResume, type PublicShareViewerRenderOptions } from "./publicShareViewerClient";
import { readPublicShareGuestSecret } from "./publicShareReviewClient";
import { loadArtifactViewer } from 'happier:public-artifact-viewers';
import { renderPublicTextHtml } from '../../../../../../ui/sources/components/artifacts/publicTextHtml';

const root = document.getElementById("public-share-viewer");
if (root) {
    let storage: Storage | null = null;
    try { storage = globalThis.localStorage ?? null; } catch { /* Blocked storage: use a page-local guest secret. */ }
    const randomBytes = (length: number) => globalThis.crypto.getRandomValues(new Uint8Array(length));
    // Only the trusted shell's origin owner can admit native inline PDF. Missing
    // or malformed delivery metadata keeps active files download-only.
    const renderOptions: PublicShareViewerRenderOptions = {
        delivery: root.getAttribute('data-public-share-delivery') === 'isolated-origin' ? 'isolated-origin' : 'main-origin',
        appUrl: root.getAttribute('data-public-share-app') ?? undefined,
        loadArtifactViewer,
        renderText: renderPublicTextHtml,
        review: {
            fetch: globalThis.fetch.bind(globalThis), origin: location.origin, storage, randomBytes,
            homeCommunitySourceId: root.getAttribute('data-home-community-source') ?? undefined,
            buildCatalogServiceUrl: root.getAttribute('data-build-catalog-service') ?? undefined,
        },
    };
    // A guest without working storage keeps its secret across retries of this link.
    let fallbackGuest: { lookupId: string; secret: string } | undefined;
    const guestSecret = (lookupId: string): string => {
        if (fallbackGuest?.lookupId === lookupId) return fallbackGuest.secret;
        fallbackGuest = undefined;
        return readPublicShareGuestSecret(storage, lookupId, randomBytes, secret => {
            fallbackGuest = { lookupId, secret };
        });
    };
    let consent = false;
    let text = "";
    let messages: readonly PublicSessionOpenedMessage[] = [];
    let token: string | null = null;
    let current: Extract<Awaited<ReturnType<typeof loadPublicShareViewerContent>>, { status: "ready" }> | null = null;
    let paging = false;
    let newerMessagesControl: HTMLElement | undefined;
    const createNewerMessagesControl = () => {
        const control = document.createElement("div");
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = "Show newer messages";
        const status = document.createElement("p");
        status.setAttribute("role", "status");
        button.addEventListener("click", () => { void showNewerMessages(button, status); });
        control.append(button, status);
        return control;
    };
    const showConsent = (resume?: Promise<PublicShareReviewResume>) => {
        renderPublicShareViewer(root, { status: "consent_required" }, () => {
            consent = true;
            void load(undefined, resume);
        }, renderOptions);
    };
    const paint = (result: NonNullable<typeof current>, resume?: PublicShareReviewResume) => {
        const beforeSeq = result.nextBeforeSeq;
        if (result.messages && token) newerMessagesControl ??= createNewerMessagesControl();
        renderPublicShareViewer(root, result, beforeSeq === null ? undefined : () => { void load(beforeSeq); }, {
            ...renderOptions, newerMessagesControl,
            review: renderOptions.review && { ...renderOptions.review, resume, onConsentRequired: showConsent },
        });
    };
    const load = async (beforeSeq?: number, resume?: Promise<PublicShareReviewResume>): Promise<void> => {
        if (beforeSeq !== undefined) {
            if (paging) return;
            paging = true;
        }
        const fragment = location.hash;
        const result = await loadPublicShareViewerContent({ location, fetch: globalThis.fetch.bind(globalThis), consent, beforeSeq, messagesAccessToken: token, guestSecret });
        if (location.hash !== fragment) return;
        paging = false;
        const canRetry = result.status === "network_error" || result.status === "rate_limited";
        if (result.status === "ready") {
            const settled = resume && await resume;
            if (location.hash !== fragment) return;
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
            paint(current, settled);
        } else if (canRetry && current && beforeSeq !== undefined) {
            paint(current);
            const notice = root.ownerDocument.createElement("p");
            notice.textContent = result.status === "rate_limited"
                ? "Too many requests for earlier messages. Try again in a moment."
                : "Earlier messages could not be reached. Try again.";
            root.append(notice);
        } else if (result.status === "consent_required") {
            showConsent(resume);
        } else {
            renderPublicShareViewer(root, result, canRetry ? () => { void load(beforeSeq, resume); } : undefined, renderOptions);
        }
    };
    const showNewerMessages = async (newerButton: HTMLButtonElement, newerStatus: HTMLParagraphElement): Promise<void> => {
        if (paging || !current?.messages || !token) return;
        paging = true;
        newerButton.setAttribute("aria-disabled", "true");
        newerStatus.textContent = "";
        const fragment = location.hash;
        const newestSeq = messages.at(-1)?.seq ?? 0;
        const byId = new Map(messages.map(message => [message.id, message]));
        let changed = false;
        let beforeSeq: number | undefined;
        try {
            do {
                const result = await loadPublicShareViewerContent({ location, fetch: globalThis.fetch.bind(globalThis), consent, beforeSeq, messagesAccessToken: token, guestSecret });
                if (location.hash !== fragment) return;
                if (result.status !== "ready") {
                    if (result.status === "network_error" || result.status === "rate_limited") {
                        newerStatus.textContent = result.status === "network_error" ? "Newer messages could not be reached. Try again."
                            : "Too many requests for newer messages. Try again in a moment.";
                    } else {
                        current = null;
                        renderPublicShareViewer(root, result, undefined, renderOptions);
                    }
                    return;
                }
                for (const message of result.messages ?? []) {
                    const shown = byId.get(message.id);
                    // The decoded rows are JSON data apart from the visual loader.
                    if (shown && JSON.stringify(shown) === JSON.stringify(message)) continue;
                    changed = true;
                    byId.set(message.id, message);
                }
                // Commit only once all pages above the visible high-water mark have arrived.
                beforeSeq = result.nextBeforeSeq !== null && result.nextBeforeSeq > newestSeq ? result.nextBeforeSeq : undefined;
                token = result.messagesAccessToken ?? token;
            } while (beforeSeq !== undefined);
            if (!changed) {
                newerStatus.textContent = "No newer messages.";
                return;
            }
            const { scrollX, scrollY } = globalThis;
            messages = [...byId.values()].sort((left, right) => left.seq - right.seq);
            current = { ...current, messages };
            paint(current);
            if (globalThis.scrollX !== scrollX || globalThis.scrollY !== scrollY) globalThis.scrollTo(scrollX, scrollY);
        } finally {
            if (location.hash === fragment) {
                paging = false;
                newerButton.setAttribute("aria-disabled", "false");
            }
        }
    };
    globalThis.addEventListener("hashchange", () => {
        disposePublicShareViewerContent(root);
        consent = false;
        text = "";
        messages = [];
        token = null;
        current = null;
        paging = false;
        newerMessagesControl = undefined;
        root.textContent = "Opening shared content…";
        void load();
    });
    void load();
}
