import { createPublicKey, timingSafeEqual } from 'node:crypto';
import type { DocumentHead, EditorDocument } from './admittedDocument.js';
import { hasCollaboraEditorOrigin, type CollaboraProof } from './discovery.js';
import type { TerminalDocument } from './documentHolder.js';
import { verifyWopiProof } from './wopiProof.js';

// https://www.collaboraoffice.com/docs/sdk/docs/theming.html: how a document starts; what the person chose there before wins.
const UI_DEFAULTS = 'TextSidebar=false;SpreadsheetSidebar=false;PresentationSidebar=false';

export type CollaboraOptions = Readonly<{
    document: EditorDocument;
    wopiSource: string;
    accessToken: string;
    title: string;
    ownerId: string;
    user: Readonly<{ id: string; name: string }>;
    postMessageOrigin: string;
    canDownload?: boolean;
    signal: AbortSignal;
    proof: CollaboraProof;
}>;

function tokenMatches(supplied: string | null, expected: string): boolean {
    if (!supplied || !expected) return false;
    const token = Buffer.from(supplied);
    const admitted = Buffer.from(expected);
    return token.length === admitted.length && timingSafeEqual(token, admitted);
}

export function collaboraLaunch(input: Pick<CollaboraOptions, 'wopiSource' | 'accessToken'> & Readonly<{
    editorUrl: string;
    serverOrigin: string;
    expiresAt: number;
}>) {
    const url = new URL(input.editorUrl);
    if (!hasCollaboraEditorOrigin(url, input.serverOrigin)) return undefined;
    url.searchParams.set('WOPISrc', input.wopiSource);
    return {
        editorUrl: url.href,
        form: { access_token: input.accessToken, access_token_ttl: String(input.expiresAt), ui_defaults: UI_DEFAULTS },
    };
}

export function createCollaboraAdapter<Final = never>(
    input: CollaboraOptions,
    finish?: (response: Response, terminal: TerminalDocument) => Final,
): (request: Request) => Promise<Response | Final> {
    const contentUrl = new URL(input.wopiSource);
    contentUrl.pathname += '/contents';
    const publicKey = ({ modulus, exponent }: CollaboraProof['current']) => createPublicKey({ format: 'jwk', key: {
        kty: 'RSA', n: Buffer.from(modulus, 'base64').toString('base64url'), e: Buffer.from(exponent, 'base64').toString('base64url'),
    } });
    const proofKeys = { current: publicKey(input.proof.current), previous: publicKey(input.proof.previous) };
    // undefined means the broker has yet to lock. null retires this single edit operation.
    let lock: string | null | undefined;
    let stamped = { head: input.document.snapshot().head, milliseconds: Date.now() };

    function editionTimestamp(head: DocumentHead): string {
        if (head.revision !== stamped.head.revision || head.sha256 !== stamped.head.sha256) {
            stamped = { head, milliseconds: Math.max(Date.now(), stamped.milliseconds + 1) };
        }
        return new Date(stamped.milliseconds).toISOString();
    }

    function lockMismatch(): Response {
        return new Response(null, { status: 409, headers: { 'x-wopi-lock': lock ?? '' } });
    }

    return async (request) => {
        const address = new URL(request.url);
        const token = address.searchParams.get('access_token');
        address.searchParams.delete('access_token');
        address.searchParams.delete('access_token_ttl');
        const metadata = address.href === input.wopiSource;
        const contents = address.href === contentUrl.href;
        if (!metadata && !contents) return new Response(null, { status: 404 });

        if (input.signal.aborted || !tokenMatches(token, input.accessToken)) {
            return new Response(null, { status: 401 });
        }
        if (!verifyWopiProof(request, input.accessToken, proofKeys)) return new Response(null, { status: 500 });
        if (request.method === 'GET') {
            const { bytes, head } = input.document.snapshot();
            if (contents) return new Response(new Uint8Array(bytes));
            return Response.json({
                BaseFileName: input.title,
                Size: bytes.byteLength,
                Version: head.revision,
                SHA256: Buffer.from(head.sha256, 'hex').toString('base64'),
                OwnerId: input.ownerId,
                UserId: input.user.id,
                UserFriendlyName: input.user.name,
                UserCanWrite: true,
                UserCanNotWriteRelative: true,
                SupportsUpdate: true,
                SupportsLocks: true,
                PostMessageOrigin: input.postMessageOrigin,
                DisableExport: !input.canDownload,
                DisablePrint: true,
                DisableCopy: false,
                LastModifiedTime: editionTimestamp(head),
            });
        }
        if (request.method !== 'POST') return new Response(null, { status: 405 });
        const override = request.headers.get('x-wopi-override');
        const suppliedLock = request.headers.get('x-wopi-lock');
        if (metadata && (override === 'LOCK' || override === 'UNLOCK')) {
            if (!suppliedLock) return new Response(null, { status: 400 });
            if (override === 'LOCK') {
                // Collabora refreshes the same lock with LOCK. This holder's route owns expiration.
                if (lock !== undefined && lock !== suppliedLock) return lockMismatch();
                lock = suppliedLock;
                return new Response(null);
            }
            if (lock !== suppliedLock) return lockMismatch();
            lock = null;
            const { head, refusal } = await input.document.settledEdition();
            const response = new Response(null);
            if (!finish) return response;
            return finish(response, refusal ? { kind: 'refused', code: refusal.reason, head,
                ...(refusal.recovery && { recovery: refusal.recovery }) } : { kind: 'closed', head });
        }
        if (!contents || override !== 'PUT') return new Response(null, { status: 405 });
        if (!suppliedLock || lock !== suppliedLock) return lockMismatch();
        try {
            const bytes = new Uint8Array(await request.arrayBuffer());
            // UNLOCK may have retired the edit while the vendor was sending the body.
            if (lock !== suppliedLock) return lockMismatch();
            const saved = await input.document.save(bytes);
            if (saved.ok) return Response.json({ LastModifiedTime: editionTimestamp(saved.head) });
            if (saved.reason === 'version_mismatch' || saved.reason === 'hash_mismatch' || saved.reason === 'expected_file_missing') {
                return Response.json({ COOLStatusCode: 1010 }, { status: 409 });
            }
            if (saved.reason === 'cancelled') return new Response(null, { status: 401 });
            if (saved.reason === 'requester_not_current') return new Response(null, { status: 403 });
            return new Response(null, { status: 503 });
        } catch {
            return new Response(null, { status: 503 });
        }
    };
}
