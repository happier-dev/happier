import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';

/** The page that opens a Workflow handed over in its own address; the fragment never reaches a server. */
export const WORKFLOW_IMPORT_LINK_PARAM = 'link';
const FRAGMENT_KEY = 'workflow';
/** This tab's copy while the person signs in, which replaces the address and may leave the page. */
const HELD_KEY = 'happier.workflowImportLink';

export function buildWorkflowImportLink(appUrl: string, documentJson: string): string {
    const encoded = encodeBase64(new TextEncoder().encode(documentJson), 'base64url');
    return `${appUrl.replace(/\/+$/u, '')}/workflows/new?importJson=${WORKFLOW_IMPORT_LINK_PARAM}#${FRAGMENT_KEY}=${encoded}`;
}

/** Sign-in is about to replace this address: keep the handed-over document in this tab until it can open. */
export function holdWorkflowImportLink(): void {
    const fragment = globalThis.location?.hash;
    if (!fragment || readWorkflowImportLink(fragment) === null) return;
    try {
        globalThis.sessionStorage.setItem(HELD_KEY, fragment);
    } catch {
        // Storage may be blocked or full. The public page still offers the link and its copy.
    }
}

/** Take the handed-over document out of this page's address, so neither history nor a reload keeps it there. */
export function takeWorkflowImportLink(): string | null {
    const location = globalThis.location;
    const document = location?.hash ? readWorkflowImportLink(location.hash) : null;
    const held = takeHeldWorkflowImportLink();
    if (document === null) return held;
    // This newer link supersedes any copy held for a sign-in that was abandoned.
    globalThis.history.replaceState(globalThis.history.state, '', `${location.pathname}${location.search}`);
    return document;
}

function takeHeldWorkflowImportLink(): string | null {
    try {
        const held = globalThis.sessionStorage.getItem(HELD_KEY);
        if (held === null) return null;
        globalThis.sessionStorage.removeItem(HELD_KEY);
        return readWorkflowImportLink(held);
    } catch {
        return null;
    }
}

/** The Workflow document an address carries, or null when it carries none that reads. */
export function readWorkflowImportLink(fragment: string): string | null {
    const encoded = new URLSearchParams(fragment.replace(/^#/u, '')).get(FRAGMENT_KEY);
    if (!encoded) return null;
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(decodeBase64(encoded, 'base64url'));
    } catch {
        return null;
    }
}
