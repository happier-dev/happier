import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { bindAdmittedDocument, type DocumentHead, type DocumentLastSave, type DraftRecovery, type EditorDocument, type SaveResult } from './admittedDocument.js';
import { readServerBase } from './connection.js';

type PublishedDocument = Readonly<{
    url: string;
    expiresAt: number;
    signal: AbortSignal;
    close(): Promise<void>;
}>;

export type DocumentAdmission = Readonly<{
    opened: Readonly<{ bytes: Uint8Array; head: DocumentHead }>;
    lifetime: AbortSignal;
    isRequesterCurrent(signal: AbortSignal): boolean | Promise<boolean>;
    write(bytes: Uint8Array, expected: DocumentHead): Promise<SaveResult>;
    publish(loopbackPort: number): Promise<PublishedDocument>;
    onRead?(): void;
}>;

type DocumentRoute = Readonly<{
    routeUrl: URL;
    documentId: string;
    expiresAt: number;
    document: EditorDocument;
    signal: AbortSignal;
}>;

export type TerminalDocument = Readonly<
    { kind: 'closed'; head: DocumentHead } | { kind: 'refused'; code: string; head: DocumentHead; recovery?: DraftRecovery }
>;

export type DocumentTransportResponse = Response | Readonly<{ response: Response; terminal: TerminalDocument }>;

type DocumentEdition = Pick<DocumentHead, 'revision' | 'sha256'>;
export type DocumentOutcome = Readonly<
    { kind: 'saved' | 'unchanged'; edition: DocumentEdition }
    | { kind: 'refused'; code: string; edition: DocumentEdition; recovery?: DraftRecovery }
    | { kind: 'stopped'; edition: DocumentEdition; lastSave: DocumentLastSave; recovery?: DraftRecovery }
>;

function documentEdition({ revision, sha256 }: DocumentHead): DocumentEdition {
    return { revision, sha256 };
}

type DocumentTransport<Launch> = Readonly<{
    launch: Launch;
    handle(request: Request): Promise<DocumentTransportResponse>;
}>;

/** Publishes one admitted edition and uses the publication's existing lifetime. */
export async function startDocumentHolder<Launch>(input: DocumentAdmission,
    configure: (route: DocumentRoute) => DocumentTransport<Launch>,
): Promise<Readonly<{ launch: Launch; settled: Promise<DocumentOutcome>; close(): Promise<void> }>> {
    input.lifetime.throwIfAborted();
    let handle: DocumentTransport<Launch>['handle'] | undefined;
    let published: PublishedDocument | undefined;
    let externalOrigin: string | undefined;
    let signal: AbortSignal | undefined;
    let document: EditorDocument | undefined;
    let closing: Promise<void> | undefined;
    let onRead = input.onRead;
    let settle: (outcome: DocumentOutcome) => void = () => undefined;
    const settled = new Promise<DocumentOutcome>(resolve => { settle = resolve; });
    const server = createServer((incoming, outgoing) => {
        const target = incoming.url;
        const receive = handle;
        if (!receive || !externalOrigin || signal?.aborted) {
            outgoing.writeHead(503).end();
            return;
        }
        if (!target?.startsWith('/') || target.startsWith('//')) {
            outgoing.writeHead(400).end();
            return;
        }
        // Only the published URL supplies the authority used by the vendor adapter.
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
            for (const item of typeof value === 'string' ? [value] : value ?? []) headers.append(name, item);
        }
        const method = incoming.method ?? 'GET';
        const init = { method, headers, ...(method === 'POST' ? { body: Readable.toWeb(incoming), duplex: 'half' } : {}) };
        const url = externalOrigin + target;
        void Promise.resolve().then(async () => {
            const result = await receive(new Request(url, init as RequestInit));
            const response = result instanceof Response ? result : result.response;
            if (method === 'GET' && response.ok && onRead) {
                const reportRead = onRead;
                onRead = undefined;
                reportRead();
            }
            try {
                outgoing.writeHead(response.status, Object.fromEntries(response.headers));
                if (response.body) {
                    await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), outgoing);
                } else {
                    outgoing.end();
                }
            } finally {
                // A disconnected vendor may miss its acknowledgment after the guarded writer has settled.
                if (!(result instanceof Response)) finish(result.terminal);
            }
        }).catch(() => {
            if (outgoing.headersSent) outgoing.destroy();
            else outgoing.writeHead(503).end();
        });
    });

    function finish(terminal: TerminalDocument) {
        const edition = documentEdition(terminal.head);
        if (terminal.kind === 'refused') {
            settle({ kind: 'refused', code: terminal.code, edition, ...(terminal.recovery && { recovery: terminal.recovery }) });
            return;
        }
        const before = input.opened.head;
        const changed = edition.revision !== before.revision || edition.sha256 !== before.sha256;
        settle({ kind: changed ? 'saved' : 'unchanged', edition });
    }

    function close(): Promise<void> {
        return closing ??= Promise.resolve().then(async () => {
            handle = undefined;
            signal?.removeEventListener('abort', onAbort);
            const closeListener = new Promise<void>(resolve => server.close(() => resolve()));
            server.closeAllConnections();
            // Report the last guarded write, including a write already admitted when the connector retired.
            void document?.settledEdition().then(({ head, lastSave, refusal }) => {
                settle({ kind: 'stopped', edition: documentEdition(head), lastSave,
                    ...(refusal?.recovery && { recovery: refusal.recovery }) });
            });
            await Promise.all([closeListener, published?.close()]);
        });
    }
    function onAbort() { void close().catch(() => undefined); }

    try {
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen({ host: '127.0.0.1', port: 0 }, () => {
                server.off('error', reject);
                resolve();
            });
        });
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('office_editor_listener_unavailable');
        input.lifetime.throwIfAborted();
        published = await input.publish(address.port);
        signal = AbortSignal.any([input.lifetime, published.signal]);
        signal.throwIfAborted();
        const routeUrl = readServerBase(published.url);
        if (!routeUrl || routeUrl.protocol !== 'https:') throw new Error('office_editor_tailnet_required');
        externalOrigin = routeUrl.origin;
        document = bindAdmittedDocument({ openedBytes: input.opened.bytes, openedHead: input.opened.head,
            signal, isRequesterCurrent: input.isRequesterCurrent, write: input.write });
        const transport = configure({ routeUrl, documentId: randomBytes(24).toString('base64url'),
            expiresAt: published.expiresAt, document, signal });
        signal.throwIfAborted();
        handle = transport.handle;
        signal.addEventListener('abort', onAbort, { once: true });
        return { launch: transport.launch, settled, close };
    } catch (error) {
        await close().catch(() => undefined);
        throw error;
    }
}
